import { createRoute, z } from '@hono/zod-openapi'
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import { getCookie, setCookie } from 'hono/cookie'
import { zipResponse } from '../lib/zip'
import { db, rows, schema } from '../db'
import type { Asset, SharedLink } from '../db/schema'
import { audit } from '../lib/audit'
import { currentUser, hashPassword, requireUser, verifyPassword } from '../lib/auth'
import { clientIp, isHttps, type Ctx } from '../lib/context'
import { randomUUID } from 'node:crypto'
import { decrypt, encrypt, randomToken, signTicket, tokenHash, verifyTicket } from '../lib/crypto'
import { linkSeal, linkSealOk, reportViolation } from '../lib/integrity'
import { fail, notFound } from '../lib/errors'
import { safeFilename, serveFile } from '../lib/files'
import { hit } from '../lib/ratelimit'
import { router } from '../lib/router'
import { getSettings } from '../lib/settings'
import { absPath, getLocation } from '../lib/storage'
import { servePlayback } from './assets'
import { masterResponse, PlaybackSchema, playbackJson, playlistResponse, segmentResponse, StreamParams, StreamQuery, streamFileResponse } from './streaming'
import { body, errors, IdParam, isoLocal, json, OkSchema, secured } from './schemas'
import { TimelineAsset } from './timeline'
import { derivativeFor } from '../media/process'
import { editedSize } from '../media/edits'

export const sharedRoutes = router()
sharedRoutes.use('/shared-links', requireUser)
sharedRoutes.use('/shared-links/*', requireUser)

// ---------- Managing my links ----------

const LinkSchema = z.object({
  id: z.string().uuid(), token: z.string(), path: z.string().openapi({ example: '/s/abc123' }),
  type: z.enum(['album', 'assets']), albumId: z.string().uuid().nullable(), albumTitle: z.string().nullable(),
  title: z.string().nullable(), description: z.string().nullable(), hasPassword: z.boolean(), allowDownload: z.boolean(), showMetadata: z.boolean(),
  expiresAt: z.string().nullable(), expired: z.boolean(), viewCount: z.number(), lastViewedAt: z.string().nullable(), createdAt: z.string(),
  assetCount: z.number(), coverAssetId: z.string().uuid().nullable(),
}).openapi('SharedLink')

async function linkDtos(ownerId: string, id?: string) {
  const r = await rows<any>(sql`
    select l.*, al.title album_title,
      case when l.type = 'album'
        then (select count(*)::int from album_assets aa join assets s on s.id = aa.asset_id where aa.album_id = l.album_id and s.deleted_at is null and s.is_live_motion = false)
        else (select count(*)::int from shared_link_assets la join assets s on s.id = la.asset_id where la.link_id = l.id and s.deleted_at is null and s.is_live_motion = false) end asset_count,
      case when l.type = 'album'
        then coalesce(al.cover_asset_id, (select s.id from album_assets aa join assets s on s.id = aa.asset_id where aa.album_id = l.album_id and s.deleted_at is null and s.is_live_motion = false order by s.taken_at desc limit 1))
        else (select s.id from shared_link_assets la join assets s on s.id = la.asset_id where la.link_id = l.id and s.deleted_at is null and s.is_live_motion = false order by s.taken_at desc limit 1) end cover_id
    from shared_links l left join albums al on al.id = l.album_id
    where l.owner_id = ${ownerId} ${id ? sql`and l.id = ${id}` : sql``}
    order by l.created_at desc`)
  const iso = (v: any) => (v == null ? null : (v instanceof Date ? v : new Date(v)).toISOString())
  return r.map((l) => {
    const token = decrypt(l.token_enc)
    const exp = iso(l.expires_at)
    return {
      id: l.id, token, path: `/s/${token}`, type: l.type, albumId: l.album_id ?? null, albumTitle: l.album_title ?? null,
      title: l.title ?? null, description: l.description ?? null, hasPassword: !!l.password_hash, allowDownload: !!l.allow_download, showMetadata: !!l.show_metadata,
      expiresAt: exp, expired: !!exp && new Date(exp) < new Date(), viewCount: Number(l.view_count), lastViewedAt: iso(l.last_viewed_at), createdAt: iso(l.created_at)!,
      assetCount: Number(l.asset_count ?? 0), coverAssetId: l.cover_id ?? null,
    }
  })
}

async function expiryFrom(days: number | null | undefined, at: string | null | undefined): Promise<Date | null> {
  const { sharing } = await getSettings()
  let exp: Date | null = at ? new Date(at) : days ? new Date(Date.now() + days * 86400_000) : null
  if (sharing.maxLinkDays) {
    const max = new Date(Date.now() + sharing.maxLinkDays * 86400_000)
    if (!exp || exp > max) exp = max
  }
  return exp
}

sharedRoutes.openapi(createRoute({ method: 'get', path: '/shared-links', tags: ['Sharing'], security: secured, summary: 'My public links', responses: { 200: json(z.array(LinkSchema)), ...errors } }),
  async (c) => c.json(await linkDtos(currentUser(c).id), 200))

const CreateLink = z.object({
  albumId: z.string().uuid().optional(), assetIds: z.array(z.string().uuid()).min(1).max(5000).optional(),
  title: z.string().trim().max(200).optional(), description: z.string().max(2000).optional(),
  password: z.string().min(4).max(200).optional(),
  expiresInDays: z.number().int().min(1).max(3650).optional(), expiresAt: z.string().datetime().optional(),
  allowDownload: z.boolean().default(true), showMetadata: z.boolean().default(false),
}).refine((b) => !!b.albumId !== !!b.assetIds, 'Give either albumId or assetIds').openapi('CreateSharedLinkRequest')

sharedRoutes.openapi(createRoute({
  method: 'post', path: '/shared-links', tags: ['Sharing'], security: secured, summary: 'Create a public link to an album or some photos (anyone with the link can view)',
  request: { body: body(CreateLink) }, responses: { 201: json(LinkSchema), ...errors },
}), async (c) => {
  const { sharing } = await getSettings()
  if (!sharing.publicLinksEnabled) fail(403, 'LINKS_DISABLED', 'Public links are turned off on this server')
  const uid = currentUser(c).id
  const b = c.req.valid('json')
  let ids: string[] = []
  if (b.albumId) {
    const [al] = await db.select().from(schema.albums).where(and(eq(schema.albums.id, b.albumId), eq(schema.albums.ownerId, uid)))
    if (!al) notFound('Album')
  } else {
    ids = (await db.select({ id: schema.assets.id }).from(schema.assets).where(and(eq(schema.assets.ownerId, uid), isNull(schema.assets.deletedAt), eq(schema.assets.isLocked, false), inArray(schema.assets.id, b.assetIds!)))).map((r) => r.id)
    if (!ids.length) fail(400, 'NO_ASSETS', 'None of those photos are yours')
  }
  const token = randomToken(18)
  const sealed = {
    id: randomUUID(), ownerId: uid, tokenHash: tokenHash(token), type: (b.albumId ? 'album' : 'assets') as 'album' | 'assets', albumId: b.albumId ?? null,
    passwordHash: b.password ? await hashPassword(b.password) : null, expiresAt: await expiryFrom(b.expiresInDays, b.expiresAt),
  }
  const [l] = await db.insert(schema.sharedLinks).values({
    ...sealed, seal: linkSeal(sealed), tokenEnc: encrypt(token),
    title: b.title || null, description: b.description || null, allowDownload: b.allowDownload, showMetadata: b.showMetadata,
  }).returning()
  if (ids.length) await db.insert(schema.sharedLinkAssets).values(ids.map((assetId) => ({ linkId: l.id, assetId })))
  await audit(c, 'share.link.created', { targetType: 'shared_link', targetId: l.id, details: { type: l.type, albumId: l.albumId, assets: ids.length, password: !!b.password, expiresAt: l.expiresAt } })
  return c.json((await linkDtos(uid, l.id))[0], 201)
})

sharedRoutes.openapi(createRoute({
  method: 'patch', path: '/shared-links/{id}', tags: ['Sharing'], security: secured, summary: 'Change a link (password: null removes it; expiresAt: null never expires)',
  request: { params: IdParam, body: body(z.object({
    title: z.string().trim().max(200).nullable().optional(), description: z.string().max(2000).nullable().optional(),
    password: z.string().min(4).max(200).nullable().optional(), expiresInDays: z.number().int().min(1).max(3650).optional(), expiresAt: z.string().datetime().nullable().optional(),
    allowDownload: z.boolean().optional(), showMetadata: z.boolean().optional(),
  }).openapi('UpdateSharedLinkRequest')) },
  responses: { 200: json(LinkSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const id = c.req.valid('param').id
  const b = c.req.valid('json')
  const [l] = await db.select().from(schema.sharedLinks).where(and(eq(schema.sharedLinks.id, id), eq(schema.sharedLinks.ownerId, uid)))
  if (!l) notFound('Link')
  const set: Partial<SharedLink> = { title: b.title, description: b.description, allowDownload: b.allowDownload, showMetadata: b.showMetadata }
  if (b.password !== undefined) set.passwordHash = b.password ? await hashPassword(b.password) : null
  if (b.expiresInDays !== undefined || b.expiresAt !== undefined) set.expiresAt = await expiryFrom(b.expiresInDays, b.expiresAt)
  // An empty PATCH body is a no-op, not an error (drizzle throws on an all-undefined set).
  if (!linkSealOk(l!)) { reportViolation('link', l!.id); notFound('Link') }
  if (set.passwordHash !== undefined || set.expiresAt !== undefined) set.seal = linkSeal({ ...l!, ...Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined)) })
  if (Object.values(set).some((v) => v !== undefined)) await db.update(schema.sharedLinks).set(set).where(eq(schema.sharedLinks.id, id))
  await audit(c, 'share.link.updated', { targetType: 'shared_link', targetId: id, details: { fields: Object.keys(b) } })
  return c.json((await linkDtos(uid, id))[0], 200)
})

sharedRoutes.openapi(createRoute({ method: 'delete', path: '/shared-links/{id}', tags: ['Sharing'], security: secured, summary: 'Revoke a link (it stops working at once)', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const r = await db.delete(schema.sharedLinks).where(and(eq(schema.sharedLinks.id, c.req.valid('param').id), eq(schema.sharedLinks.ownerId, currentUser(c).id))).returning()
  if (!r.length) notFound('Link')
  await audit(c, 'share.link.revoked', { targetType: 'shared_link', targetId: r[0].id })
  return c.json({ ok: true }, 200)
})

// ---------- Public access (no account needed) ----------

const ptags = ['Public share']
const TokenParam = z.object({ token: z.string().min(10).max(100) })
const ticketCookie = (l: SharedLink) => `px_share_${l.id.slice(0, 8)}`

/** Resolve a token to a usable link, or throw. `unlocked` = password not needed or already given. */
async function resolve(c: Ctx, token: string, needUnlocked = true) {
  const { sharing } = await getSettings()
  if (!sharing.publicLinksEnabled) fail(404, 'LINK_NOT_FOUND', 'This link does not exist or was removed')
  const [row] = await db.select({ l: schema.sharedLinks, ownerName: schema.users.name, ownerStatus: schema.users.status }).from(schema.sharedLinks)
    .innerJoin(schema.users, eq(schema.users.id, schema.sharedLinks.ownerId)).where(eq(schema.sharedLinks.tokenHash, tokenHash(token)))
  if (row && !linkSealOk(row.l)) { reportViolation('link', row.l.id); fail(404, 'LINK_NOT_FOUND', 'This link does not exist or was removed') }
  if (!row || row.ownerStatus !== 'active') fail(404, 'LINK_NOT_FOUND', 'This link does not exist or was removed')
  const l = row!.l
  if (l.expiresAt && l.expiresAt < new Date()) fail(410, 'LINK_EXPIRED', 'This link has expired')
  let unlocked = !l.passwordHash
  if (!unlocked) {
    const t = c.req.header('x-share-ticket') ?? getCookie(c, ticketCookie(l))
    const v = t ? verifyTicket<{ k: string; l: string; p: string }>(t) : null
    unlocked = !!v && v.k === 'share' && v.l === l.id && v.p === l.passwordHash!.slice(-16)
  }
  if (needUnlocked && !unlocked) fail(401, 'PASSWORD_REQUIRED', 'This link is password protected')
  return { link: l, ownerName: row!.ownerName, unlocked }
}

/** Which rows a link shows. The motion half of a Live Photo is part of its still, not an item of its own. */
const linkAssetsWhere = (l: SharedLink) => sql`${schema.assets.deletedAt} is null and ${schema.assets.isLocked} = false
  and ${schema.assets.isLiveMotion} = false and ${linkMembership(l)}`

const linkMembership = (l: SharedLink, id: SQL = sql`${schema.assets.id}`) => l.type === 'album'
  ? sql`exists (select 1 from album_assets aa where aa.album_id = ${l.albumId} and aa.asset_id = ${id})`
  : sql`exists (select 1 from shared_link_assets la where la.link_id = ${l.id} and la.asset_id = ${id})`

async function linkAsset(l: SharedLink, id: string): Promise<Asset> {
  const [a] = await db.select().from(schema.assets).where(and(eq(schema.assets.id, id), linkAssetsWhere(l)))
  if (!a) notFound('Photo')
  return a!
}

/** A video the link may play: one of its items, or the motion half of a Live Photo it shows. */
async function linkVideo(l: SharedLink, id: string): Promise<Asset> {
  const [a] = await db.select().from(schema.assets).where(and(eq(schema.assets.id, id), sql`${schema.assets.deletedAt} is null and ${schema.assets.isLocked} = false and (
    (${schema.assets.isLiveMotion} = false and ${linkMembership(l)})
    or exists (select 1 from assets still where still.live_photo_video_id = ${schema.assets.id}
      and still.deleted_at is null and still.is_locked = false and ${linkMembership(l, sql`still.id`)}))`))
  if (!a) notFound('Photo')
  return a!
}

const PublicMeta = z.object({
  title: z.string(), description: z.string().nullable(), ownerName: z.string(), type: z.enum(['album', 'assets']),
  passwordRequired: z.boolean(), allowDownload: z.boolean(), showMetadata: z.boolean(), expiresAt: z.string().nullable(),
  assetCount: z.number(), coverAssetId: z.string().nullable(), serverName: z.string(),
}).openapi('PublicShare')

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}', tags: ptags, summary: 'What a public link shows. 401 PASSWORD_REQUIRED (with title/owner in details) until unlocked.',
  request: { params: TokenParam }, responses: { 200: json(PublicMeta), ...errors },
}), async (c) => {
  const { link: l, ownerName, unlocked } = await resolve(c, c.req.valid('param').token, false)
  const s = await getSettings()
  let title = l.title
  if (!title && l.albumId) title = (await db.select({ t: schema.albums.title }).from(schema.albums).where(eq(schema.albums.id, l.albumId)))[0]?.t ?? null
  const base = { title: title || `Photos from ${ownerName}`, ownerName, serverName: s.server.name }
  if (!unlocked) fail(401, 'PASSWORD_REQUIRED', 'This link is password protected', base)
  const [cnt] = await db.select({ n: sql<number>`count(*)::int`, cover: sql<string | null>`(array_agg(${schema.assets.id} order by ${schema.assets.takenAt} desc))[1]` }).from(schema.assets).where(linkAssetsWhere(l))
  await db.update(schema.sharedLinks).set({ viewCount: sql`${schema.sharedLinks.viewCount} + 1`, lastViewedAt: new Date() }).where(eq(schema.sharedLinks.id, l.id))
  return c.json({
    ...base, description: l.description, type: l.type, passwordRequired: !!l.passwordHash, allowDownload: l.allowDownload, showMetadata: l.showMetadata,
    expiresAt: l.expiresAt?.toISOString() ?? null, assetCount: cnt.n, coverAssetId: cnt.cover ?? null,
  }, 200)
})

sharedRoutes.openapi(createRoute({
  method: 'post', path: '/shared/{token}/unlock', tags: ptags, summary: 'Give the link password. Sets a cookie and returns a ticket (send as x-share-ticket from apps).',
  request: { params: TokenParam, body: body(z.object({ password: z.string().max(200) })) },
  responses: { 200: json(z.object({ ticket: z.string() })), ...errors },
}), async (c) => {
  const { link: l } = await resolve(c, c.req.valid('param').token, false)
  if (!l.passwordHash) fail(400, 'NO_PASSWORD', 'This link has no password')
  const rl = hit(`share-unlock:${clientIp(c) ?? '?'}:${l.id}`, 10, 15 * 60_000)
  if (!rl.ok) fail(429, 'RATE_LIMITED', `Too many attempts. Try again in ${Math.ceil(rl.retryAfterSec / 60)} min.`)
  if (!(await verifyPassword(c.req.valid('json').password, l.passwordHash!))) fail(401, 'WRONG_PASSWORD', 'Wrong password')
  const ttl = 7 * 86400
  const ticket = signTicket({ k: 'share', l: l.id, p: l.passwordHash!.slice(-16) }, ttl)
  setCookie(c, ticketCookie(l), ticket, { httpOnly: true, sameSite: 'Lax', secure: isHttps(c), path: '/api/shared', maxAge: ttl })
  return c.json({ ticket }, 200)
})

const PublicAsset = TimelineAsset.extend({
  originalFilename: z.string().nullable(), cameraModel: z.string().nullable(), place: z.string().nullable(),
}).openapi('PublicAsset')

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/assets', tags: ptags, summary: 'Photos in the link, newest first',
  request: { params: TokenParam }, responses: { 200: json(z.array(PublicAsset)), ...errors },
}), async (c) => {
  const { link: l } = await resolve(c, c.req.valid('param').token)
  const a = schema.assets
  const list = await db.select().from(a).where(linkAssetsWhere(l)).orderBy(desc(a.takenAt), desc(a.id))
  const meta = l.showMetadata
  return c.json(list.map((x) => ({
    id: x.id, type: x.type, status: x.status, ...editedSize(x.width, x.height, x.edits), editedAt: x.editedAt?.toISOString() ?? null, takenAt: isoLocal(x.takenAt), durationMs: x.durationMs,
    isFavorite: false, thumbhash: x.thumbhash, deletedAt: null,
    livePhotoVideoId: x.livePhotoVideoId,
    originalFilename: meta ? x.originalFilename : null, cameraModel: meta ? x.cameraModel : null,
    place: meta ? ([x.city, x.state, x.country].filter(Boolean).join(', ') || null) : null,
  })), 200)
})

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/assets/{id}/thumbnail', tags: ptags, summary: 'Thumbnail or preview',
  request: { params: TokenParam.merge(IdParam), query: z.object({ size: z.enum(['thumb', 'preview']).default('thumb') }) },
  responses: { 200: { description: 'WebP image' }, ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  const { link } = await resolve(c, p.token)
  const a = await linkAsset(link, p.id)
  const loc = await getLocation(a.storageLocationId)
  const rel = derivativeFor(a, c.req.valid('query').size)
  if (!rel) notFound('Thumbnail')
  return serveFile(c, absPath(loc, rel!), 'image/webp', { cache: 'private, max-age=86400' })
})

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/assets/{id}/video', tags: ptags, summary: 'Video playback, also the motion half of a shared Live Photo (supports Range)',
  request: { params: TokenParam.merge(IdParam) }, responses: { 200: { description: 'Video' }, 206: { description: 'Partial content' }, ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  const { link } = await resolve(c, p.token)
  const a = await linkVideo(link, p.id)
  if (a.type !== 'video') fail(400, 'NOT_A_VIDEO', 'This item is a photo')
  return servePlayback(c, a)
})

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/assets/{id}/playback', tags: ptags, summary: 'How to play a shared video (see /assets/{id}/playback)',
  request: { params: TokenParam.merge(IdParam) }, responses: { 200: json(PlaybackSchema), ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  const { link } = await resolve(c, p.token)
  const a = await linkVideo(link, p.id)
  return playbackJson(c, a, `/api/shared/${p.token}/assets/${a.id}`)
})

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/assets/{id}/stream/master.m3u8', tags: ptags, summary: 'HLS master playlist of a shared video',
  request: { params: TokenParam.merge(IdParam) }, responses: { ...playlistResponse, ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  const { link } = await resolve(c, p.token)
  return masterResponse(await linkVideo(link, p.id))
})

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/assets/{id}/stream/{q}/{file}', tags: ptags, summary: 'HLS playlist or segment of a shared video',
  request: { params: TokenParam.merge(IdParam).merge(StreamParams), query: StreamQuery }, responses: { ...playlistResponse, ...segmentResponse, ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  const { link } = await resolve(c, p.token)
  return streamFileResponse(await linkVideo(link, p.id), p.q, p.file, c.req.valid('query').v)
})

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/assets/{id}/original', tags: ptags, summary: 'Download the original (only if the owner allowed downloads)',
  request: { params: TokenParam.merge(IdParam) }, responses: { 200: { description: 'File' }, ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  const { link } = await resolve(c, p.token)
  if (!link.allowDownload) fail(403, 'DOWNLOAD_DISABLED', 'The owner turned off downloads for this link')
  const a = await linkAsset(link, p.id)
  const loc = await getLocation(a.storageLocationId)
  return serveFile(c, absPath(loc, a.originalPath), a.mimeType, { downloadName: publicName(a, link.showMetadata), cache: 'private, max-age=86400' })
})

sharedRoutes.openapi(createRoute({
  method: 'get', path: '/shared/{token}/download', tags: ptags, summary: 'Everything in the link as a ZIP (only if downloads are allowed)',
  request: { params: TokenParam }, responses: { 200: { description: 'ZIP archive' }, ...errors },
}), async (c) => {
  const { link: l } = await resolve(c, c.req.valid('param').token)
  if (!l.allowDownload) fail(403, 'DOWNLOAD_DISABLED', 'The owner turned off downloads for this link')
  const list = await db.select().from(schema.assets).where(linkAssetsWhere(l))
  const entries = await Promise.all(list.map(async (a) => ({ path: absPath(await getLocation(a.storageLocationId), a.originalPath), name: publicName(a, l.showMetadata), size: a.sizeBytes })))
  return zipResponse(entries, 'PhotoX-shared.zip')
})

/** File name shown to link visitors: the original one only when the owner shares details. */
function publicName(a: { id: string; originalFilename: string }, showMetadata: boolean) {
  const clean = safeFilename(a.originalFilename)
  if (showMetadata) return clean
  const dot = clean.lastIndexOf('.')
  return `photo-${a.id.slice(0, 8)}${dot > 0 ? clean.slice(dot).toLowerCase() : ''}`
}
