import { router } from '../lib/router'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { config } from '../config'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'
import { currentUser, requireUser } from '../lib/auth'
import type { AppEnv, Ctx } from '../lib/context'
import { fail, notFound } from '../lib/errors'
import { safeFilename, serveFile } from '../lib/files'
import { absPath, getDefaultLocation, getLocation } from '../lib/storage'
import { enqueue, enqueueMany } from '../jobs/queue'
import { deleteAssetsPermanently } from '../jobs/handlers'
import { facesReady, pruneEmptyPeople, removeFacesOfAssets } from '../media/faces'
import { removeSmartOfAssets, smartReady } from '../media/smart'
import { detectMedia } from '../media/mime'
import { SNIFF_BYTES } from '../media/sniff'
import { EncryptWriter } from '../lib/cryptfile'
import { checkQuota, ingestStaged, newStagingPath } from '../lib/ingest'
import { storedExists } from '../lib/stored'
import { zipResponse } from '../lib/zip'
import { getViewableAsset, isUnlocked, requireUnlocked, scopeOf, viewableSql } from '../lib/access'
import { cloneAsset, partnerOf, partnerShared } from '../lib/duo'
import { cascadeToMotion, pairLivePhoto } from '../media/live'
import { derivativeFor, loadImage, renderEdits } from '../media/process'
import { applyEdits, EditsSchema, isIdentity } from '../media/edits'
import { autoEnhance, imageStats } from '../media/editmath'
import { hit } from '../lib/ratelimit'
import { assetDto, AssetSchema, body, errors, IdParam, isoLocal, json, OkSchema, parseFps, secured } from './schemas'
import { masterResponse, PlaybackSchema, playbackJson, playlistResponse, segmentResponse, StreamParams, StreamQuery, streamFileResponse } from './streaming'

export const assetRoutes = router()
assetRoutes.use('/assets', requireUser)
assetRoutes.use('/assets/*', requireUser)
assetRoutes.use('/trash/*', requireUser)
const tags = ['Assets']

export async function getOwnedAsset(c: Ctx, id: string): Promise<Asset> {
  const [a] = await db.select().from(schema.assets).where(and(eq(schema.assets.id, id), eq(schema.assets.ownerId, currentUser(c).id))).limit(1)
  if (!a || (a.isLocked && !isUnlocked(c))) notFound('Photo')
  return a!
}

const UploadResult = z.object({
  id: z.string().uuid(),
  duplicate: z.boolean().openapi({ description: 'True if this exact file was already in the library (nothing new stored)' }),
  status: z.enum(['processing', 'ready', 'failed']),
}).openapi('UploadResult')

assetRoutes.openapi(createRoute({
  method: 'post', path: '/assets', tags, security: secured,
  summary: 'Upload one photo or video (raw request body)',
  description: 'Send the file bytes as the request body. Metadata travels in headers so the server can stream to disk without buffering.',
  request: {
    headers: z.object({
      'x-filename': z.string().openapi({ description: 'Original file name, URI-encoded' }),
      'x-file-modified': z.string().optional().openapi({ description: 'File last-modified time, ms since epoch' }),
      'x-timezone-offset': z.string().optional().openapi({ description: 'Client UTC offset in minutes east of UTC (e.g. 330 for IST)' }),
    }),
    body: { required: true, content: { 'application/octet-stream': { schema: z.string().openapi({ type: 'string', format: 'binary' }) } } },
  },
  responses: { 201: json(UploadResult, 'Stored'), 200: json(UploadResult, 'Duplicate'), ...errors, 413: json(z.any(), 'Too large / over quota') },
}), async (c) => {
  const user = currentUser(c)
  const h = c.req.valid('header')
  const filename = safeFilename(decodeURIComponent(h['x-filename']))
  if (!detectMedia(filename, c.req.header('content-type'))) fail(415, 'UNSUPPORTED_TYPE', `Unsupported file type: ${filename}`)
  const tzOffset = h['x-timezone-offset'] !== undefined ? Number(h['x-timezone-offset']) : -new Date().getTimezoneOffset()
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > config.maxUploadBytes) fail(413, 'TOO_LARGE', 'File is too large')
  await checkQuota(user, declared)

  const body = c.req.raw.body
  if (!body) fail(400, 'EMPTY_BODY', 'No file data received')
  const loc = await getDefaultLocation()
  const tmp = await newStagingPath(loc)
  // Encrypted as it arrives: the plain bytes never reach the disk, whatever the size.
  const w = await new EncryptWriter(tmp, { sha1: true, headBytes: SNIFF_BYTES }).open()
  let done: { size: number; sha1: string | null }
  try {
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      if (w.bytes + chunk.byteLength > config.maxUploadBytes) fail(413, 'TOO_LARGE', 'File is too large')
      await w.write(chunk)
    }
    done = await w.close()
  } catch (e) {
    await w.abort()
    throw e
  }
  const r = await ingestStaged(c, user, { loc, path: tmp, size: done.size, sha1: done.sha1!, head: w.head }, {
    filename, tzOffset, modifiedMs: Number(h['x-file-modified']) || null,
  })
  return c.json(r.body, r.code)
})

assetRoutes.openapi(createRoute({
  method: 'post', path: '/assets/exists', tags, security: secured, summary: 'Which of these SHA-1 checksums are already in my library? (used by app backup)',
  request: { body: body(z.object({ checksums: z.array(z.string().regex(/^[a-f0-9]{40}$/i)).max(5000) }).openapi('ExistsRequest')) },
  responses: { 200: json(z.object({
    existing: z.array(z.object({ checksum: z.string(), id: z.string().uuid() })),
    partner: z.array(z.object({ checksum: z.string(), id: z.string().uuid() })).openapi({ description: 'Not in my library but in my Duo partner\'s shared library: claim them with /assets/claim instead of uploading' }),
  }).openapi('ExistsResponse')), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const sums = [...new Set(c.req.valid('json').checksums.map((s) => s.toLowerCase()))]
  const found = sums.length ? await db.select({ checksum: schema.assets.checksum, id: schema.assets.id }).from(schema.assets)
    .where(and(eq(schema.assets.ownerId, uid), inArray(schema.assets.checksum, sums))) : []
  const have = new Set(found.map((f) => f.checksum))
  const rest = sums.filter((s) => !have.has(s))
  const p = rest.length ? await partnerOf(uid) : null
  const partner = p ? await db.selectDistinctOn([schema.assets.checksum], { checksum: schema.assets.checksum, id: schema.assets.id }).from(schema.assets)
    .where(and(partnerShared(p), inArray(schema.assets.checksum, rest))) : []
  return c.json({ existing: found, partner }, 200)
})

assetRoutes.openapi(createRoute({
  method: 'post', path: '/assets/claim', tags, security: secured,
  summary: 'Add files my Duo partner already uploaded to my library without uploading them again',
  description: 'For each checksum found in the partner\'s shared library, creates my own row pointing at the same stored file. Checksums the partner does not share are reported as missing (upload those normally).',
  request: { body: body(z.object({ checksums: z.array(z.string().regex(/^[a-f0-9]{40}$/i)).min(1).max(1000) }).openapi('ClaimRequest')) },
  responses: { 200: json(z.object({
    claimed: z.array(z.object({ checksum: z.string(), id: z.string().uuid(), alreadyHad: z.boolean() })),
    missing: z.array(z.string()),
  }).openapi('ClaimResponse')), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const sums = [...new Set(c.req.valid('json').checksums.map((s) => s.toLowerCase()))]
  const p = await partnerOf(uid)
  const claimed: { checksum: string; id: string; alreadyHad: boolean }[] = []
  const missing: string[] = []
  const shared = p ? await db.select().from(schema.assets).where(and(partnerShared(p), inArray(schema.assets.checksum, sums))) : []
  const byChecksum = new Map(shared.map((s) => [s.checksum, s]))
  for (const sum of sums) {
    const src = byChecksum.get(sum)
    if (!src) { missing.push(sum); continue }
    const { asset, created } = await cloneAsset(src, uid)
    if (!created && asset.deletedAt) await db.update(schema.assets).set({ deletedAt: null, updatedAt: new Date() }).where(eq(schema.assets.id, asset.id))
    if (created) await pairLivePhoto(asset.id)
    claimed.push({ checksum: sum, id: asset.id, alreadyHad: !created })
  }
  return c.json({ claimed, missing }, 200)
})

const AssetDetail = AssetSchema.extend({
  albums: z.array(z.object({
    id: z.string().uuid(), title: z.string(),
    coverAssetId: z.string().uuid().nullable(),
    assetCount: z.number(),
    startDate: z.string().nullable().openapi({ description: 'Local time of the oldest item' }),
    endDate: z.string().nullable(),
  })),
  fps: z.number().nullable().openapi({ description: 'Videos: frames per second of the original' }),
  owned: z.boolean().openapi({ description: 'False when you see this photo through a shared album or your Duo partner' }),
  ownerName: z.string(),
  fromPartner: z.boolean().openapi({ description: 'In your Duo partner\'s library; use /duo/save to keep your own copy' }),
}).openapi('AssetDetail')

assetRoutes.openapi(createRoute({ method: 'get', path: '/assets/{id}', tags, security: secured, summary: 'Photo details (yours, or shared with you through an album)', request: { params: IdParam }, responses: { 200: json(AssetDetail), ...errors } }), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  const uid = currentUser(c).id
  // Only list albums this user can see.
  // Same counting as the album list: live-motion halves and trashed items are not items of their own.
  const shown = sql`from album_assets x join assets s on s.id = x.asset_id where x.album_id = ${schema.albums.id} and s.deleted_at is null and s.is_live_motion = false`
  const albumRows = await db.select({
    id: schema.albums.id, title: schema.albums.title,
    coverAssetId: sql<string | null>`coalesce(${schema.albums.coverAssetId}, (select s.id ${shown} order by s.taken_at desc limit 1))`,
    assetCount: sql<number>`(select count(*)::int ${shown})`,
    startDate: sql<string | null>`(select min(s.taken_at)::text ${shown})`,
    endDate: sql<string | null>`(select max(s.taken_at)::text ${shown})`,
  }).from(schema.albumAssets)
    .innerJoin(schema.albums, eq(schema.albums.id, schema.albumAssets.albumId))
    .where(and(eq(schema.albumAssets.assetId, a.id), sql`(${schema.albums.ownerId} = ${uid} or exists (select 1 from album_members m where m.album_id = ${schema.albums.id} and m.user_id = ${uid}))`))
  const [o] = await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, a.ownerId))
  const { owned, ...asset } = a
  const p = owned ? null : await partnerOf(uid)
  const dto = assetDto(asset)
  const albums = albumRows.map((r) => ({ ...r, assetCount: Number(r.assetCount), startDate: r.startDate ? isoLocal(r.startDate) : null, endDate: r.endDate ? isoLocal(r.endDate) : null }))
  // Edits and favorites are personal to the owner's row.
  return c.json({ ...dto, isFavorite: owned && dto.isFavorite, albums, fps: a.type === 'video' ? parseFps((a.exif as { fps?: unknown } | null)?.fps) : null, owned, ownerName: o?.name ?? '', fromPartner: !!p && p.id === a.ownerId }, 200)
})

const PatchAsset = z.object({
  isFavorite: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  description: z.string().max(5000).nullable().optional(),
  takenAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/).optional().openapi({ description: 'Correct the date/time (local)' }),
}).openapi('UpdateAssetRequest')

assetRoutes.openapi(createRoute({ method: 'patch', path: '/assets/{id}', tags, security: secured, summary: 'Update a photo', request: { params: IdParam, body: body(PatchAsset) }, responses: { 200: json(AssetSchema), ...errors } }), async (c) => {
  const a = await getOwnedAsset(c, c.req.valid('param').id)
  const b = c.req.valid('json')
  const [u] = await db.update(schema.assets).set({
    isFavorite: b.isFavorite, isArchived: b.isArchived, description: b.description,
    takenAt: b.takenAt ? b.takenAt.replace('T', ' ').padEnd(19, ':00').slice(0, 19) : undefined, updatedAt: new Date(),
  }).where(eq(schema.assets.id, a.id)).returning()
  // The motion half of a Live Photo follows its still wherever it goes.
  if (b.isArchived !== undefined || b.takenAt) await cascadeToMotion([a.id], { isArchived: b.isArchived, takenAt: u.takenAt })
  return c.json(assetDto(u), 200)
})

const BulkAction = z.object({
  ids: z.array(z.string().uuid()).min(1).max(5000),
  action: z.enum(['favorite', 'unfavorite', 'archive', 'unarchive', 'trash', 'restore', 'delete', 'lock', 'unlock']),
}).openapi('BulkAssetRequest')

assetRoutes.openapi(createRoute({
  method: 'post', path: '/assets/bulk', tags, security: secured,
  summary: 'Apply an action to many photos. "delete" is permanent and works on items in trash, or in the Locked folder while it is unlocked.',
  description: '"lock" moves items into the Locked folder (needs a PIN; removes them from albums and shared links). "unlock" and any change to locked items needs an unlocked session.',
  request: { body: body(BulkAction) }, responses: { 200: json(z.object({ affected: z.number() }).openapi('BulkResult')), ...errors },
}), async (c) => {
  const { ids, action } = c.req.valid('json')
  const user = currentUser(c)
  const unlocked = isUnlocked(c)
  const mineIds = and(eq(schema.assets.ownerId, user.id), inArray(schema.assets.id, ids))
  const own = and(mineIds, unlocked ? undefined : eq(schema.assets.isLocked, false))
  const now = new Date()
  if (action === 'lock') {
    if (!user.lockedPinHash) fail(400, 'NO_PIN', 'Set a Locked folder PIN first')
    const r = await db.update(schema.assets).set({ isLocked: true, updatedAt: now })
      .where(and(mineIds, isNull(schema.assets.deletedAt), eq(schema.assets.isLocked, false))).returning({ id: schema.assets.id })
    const moved = r.map((x) => x.id)
    await cascadeToMotion(moved, { isLocked: true })
    if (moved.length) {
      // Nothing in the Locked folder is ever grouped into People.
      await removeFacesOfAssets(moved)
      await pruneEmptyPeople(user.id)
      // ...nor found by Smart search.
      await removeSmartOfAssets(moved)
      await db.delete(schema.albumAssets).where(inArray(schema.albumAssets.assetId, moved))
      await db.delete(schema.sharedLinkAssets).where(inArray(schema.sharedLinkAssets.assetId, moved))
      await db.update(schema.albums).set({ coverAssetId: null }).where(inArray(schema.albums.coverAssetId, moved))
    }
    return c.json({ affected: moved.length }, 200)
  }
  if (action === 'unlock') {
    requireUnlocked(c)
    const r = await db.update(schema.assets).set({ isLocked: false, updatedAt: now }).where(and(mineIds, eq(schema.assets.isLocked, true))).returning({ id: schema.assets.id })
    await cascadeToMotion(r.map((x) => x.id), { isLocked: false })
    // Back in the normal library: look for faces again (they were thrown away when it was locked).
    if (r.length && (await facesReady())) await enqueueMany('faces.detect', r.map((x) => ({ assetId: x.id })), { priority: -5, maxAttempts: 2 })
    if (r.length && (await smartReady())) await enqueueMany('smart.embed', r.map((x) => ({ assetId: x.id })), { priority: -5, maxAttempts: 2 })
    return c.json({ affected: r.length }, 200)
  }
  const set: Partial<Asset> | null =
    action === 'favorite' ? { isFavorite: true } : action === 'unfavorite' ? { isFavorite: false }
      : action === 'archive' ? { isArchived: true } : action === 'unarchive' ? { isArchived: false }
        : action === 'trash' ? { deletedAt: now } : action === 'restore' ? { deletedAt: null } : null
  if (set) {
    const r = await db.update(schema.assets).set({ ...set, updatedAt: now })
      .where(action === 'restore' ? and(own, isNotNull(schema.assets.deletedAt))
        // Locked items skip the trash (it is visible without the PIN): delete them from the Locked folder instead.
        : action === 'trash' ? and(own, isNull(schema.assets.deletedAt), eq(schema.assets.isLocked, false)) : own)
      .returning({ id: schema.assets.id })
    // Favorites are about the still alone; everything else moves the pair together.
    if (action !== 'favorite' && action !== 'unfavorite') await cascadeToMotion(r.map((x) => x.id), set)
    return c.json({ affected: r.length }, 200)
  }
  const inTrash = await db.select({ id: schema.assets.id }).from(schema.assets)
    .where(and(own, or(isNotNull(schema.assets.deletedAt), unlocked ? eq(schema.assets.isLocked, true) : undefined)))
  await deleteAssetsPermanently(inTrash.map((r) => r.id))
  return c.json({ affected: inTrash.length }, 200)
})

const browserImage = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/thumbnail', tags, security: secured, summary: 'Thumbnail (grid) or preview (viewer) image, WebP',
  request: { params: IdParam, query: z.object({
    size: z.enum(['thumb', 'preview']).default('thumb'),
    original: z.enum(['1', 'true']).optional().openapi({ description: 'Ignore edits (used by the editor)' }),
    v: z.string().max(64).optional().openapi({ description: 'Cache buster (editedAt); ignored by the server' }),
  }) },
  responses: { 200: { description: 'Image', content: { 'image/webp': { schema: z.string().openapi({ format: 'binary' }) } } }, ...errors },
}), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  const q = c.req.valid('query')
  const loc = await getLocation(a.storageLocationId)
  const rel = derivativeFor(a, q.size, !!q.original)
  if (rel) return serveFile(c, absPath(loc, rel), 'image/webp', { cache: 'private, max-age=2592000' })
  if (a.type === 'image' && browserImage.has(a.mimeType)) return serveFile(c, absPath(loc, a.originalPath), a.mimeType)
  return notFound('Thumbnail')
})

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/clip', tags, security: secured,
  summary: 'Preview clip: about 3 silent seconds, small H.264 MP4, for autoplay in the grid (videos and Live Photo motion halves)',
  request: { params: IdParam },
  responses: { 200: { description: 'MP4', content: { 'video/mp4': { schema: z.string().openapi({ format: 'binary' }) } } }, 206: { description: 'Partial content' }, ...errors },
}), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  if (a.type !== 'video') fail(400, 'NOT_A_VIDEO', 'This item is a photo')
  if (!a.clipPath) fail(404, 'NO_CLIP', a.clipPath === null ? 'The preview clip is not made yet' : 'This video has no preview clip')
  const loc = await getLocation(a.storageLocationId)
  return serveFile(c, absPath(loc, a.clipPath), 'video/mp4', { cache: 'private, max-age=2592000' })
})

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/original', tags, security: secured, summary: 'Original file (supports Range for video streaming)',
  request: { params: IdParam, query: z.object({ download: z.enum(['1', 'true']).optional() }) },
  responses: { 200: { description: 'File' }, 206: { description: 'Partial content' }, ...errors },
}), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  const loc = await getLocation(a.storageLocationId)
  return serveFile(c, absPath(loc, a.originalPath), a.mimeType, { downloadName: c.req.valid('query').download ? a.originalFilename : undefined, cache: 'private, max-age=86400' })
})

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/video', tags, security: secured,
  summary: 'The video file as stored, for players that can play it (supports Range). Use /playback to decide between this and the converted stream.',
  request: { params: IdParam }, responses: { 200: { description: 'Video' }, 206: { description: 'Partial content' }, ...errors },
}), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  if (a.type !== 'video') fail(400, 'NOT_A_VIDEO', 'This item is a photo')
  return servePlayback(c, a)
})

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/playback', tags, security: secured,
  summary: 'How to play a video: the original as it is, or a stream converted while watching (when the device cannot play it or the connection is slow)',
  request: { params: IdParam }, responses: { 200: json(PlaybackSchema), ...errors },
}), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  return playbackJson(c, a, `/api/assets/${a.id}`)
})

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/stream/master.m3u8', tags, security: secured,
  summary: 'HLS master playlist (one entry per quality). Converted on the fly with the current video settings.',
  request: { params: IdParam }, responses: { ...playlistResponse, ...errors },
}), async (c) => masterResponse(await getViewableAsset(c, c.req.valid('param').id)))

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/stream/{q}/{file}', tags, security: secured,
  summary: 'HLS playlist ("index.m3u8") or segment ("{n}.ts") of one quality. 503 STREAM_BUSY means try again shortly.',
  request: { params: IdParam.merge(StreamParams), query: StreamQuery }, responses: { ...playlistResponse, ...segmentResponse, ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  return streamFileResponse(await getViewableAsset(c, p.id), p.q, p.file, c.req.valid('query').v)
})

// ---------- Edits (non-destructive) ----------

assetRoutes.openapi(createRoute({
  method: 'put', path: '/assets/{id}/edits', tags: ['Edits'], security: secured,
  summary: 'Save edits (rotate, flip, crop, light and colour, filter). The original file is kept unchanged.',
  request: { params: IdParam, body: body(EditsSchema) }, responses: { 200: json(AssetSchema), ...errors },
}), async (c) => {
  const a = await getOwnedAsset(c, c.req.valid('param').id)
  if (a.type !== 'image') fail(400, 'NOT_AN_IMAGE', 'Only photos can be edited')
  if (a.status !== 'ready') fail(409, 'NOT_READY', 'This photo is still being processed')
  const e = c.req.valid('json')
  await db.update(schema.assets).set({ edits: isIdentity(e) ? null : e, updatedAt: new Date() }).where(eq(schema.assets.id, a.id))
  try {
    await renderEdits(a.id)
  } catch (err: any) {
    await db.update(schema.assets).set({ edits: a.edits }).where(eq(schema.assets.id, a.id))
    fail(422, 'EDIT_FAILED', `Could not apply the edits: ${err?.message ?? err}`)
  }
  const [u] = await db.select().from(schema.assets).where(eq(schema.assets.id, a.id))
  return c.json(assetDto(u), 200)
})

assetRoutes.openapi(createRoute({
  method: 'delete', path: '/assets/{id}/edits', tags: ['Edits'], security: secured, summary: 'Revert to the original',
  request: { params: IdParam }, responses: { 200: json(AssetSchema), ...errors },
}), async (c) => {
  const a = await getOwnedAsset(c, c.req.valid('param').id)
  await db.update(schema.assets).set({ edits: null, updatedAt: new Date() }).where(eq(schema.assets.id, a.id))
  try {
    await renderEdits(a.id)
  } catch (err: any) {
    await db.update(schema.assets).set({ edits: a.edits }).where(eq(schema.assets.id, a.id))
    fail(422, 'EDIT_FAILED', `Could not revert to the original: ${err?.message ?? err}`)
  }
  const [u] = await db.select().from(schema.assets).where(eq(schema.assets.id, a.id))
  return c.json(assetDto(u), 200)
})

const EnhanceSchema = z.object({
  exposure: z.number().int().optional(), brilliance: z.number().int().optional(), highlights: z.number().int().optional(),
  shadows: z.number().int().optional(), contrast: z.number().int().optional(), brightness: z.number().int().optional(),
  blackPoint: z.number().int().optional(), saturation: z.number().int().optional(), vibrance: z.number().int().optional(),
  warmth: z.number().int().optional(), tint: z.number().int().optional(), sharpness: z.number().int().optional(),
  definition: z.number().int().optional(), vignette: z.number().int().optional(),
}).openapi('EnhanceSuggestion', { description: 'Slider values suggested from the histogram. Only the sliders worth moving are present.' })

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/enhance', tags: ['Edits'], security: secured,
  summary: 'Suggested slider values from the photo histogram (a plain levels/shadow/vibrance calculation, not AI)',
  request: { params: IdParam }, responses: { 200: json(EnhanceSchema), ...errors, 429: json(z.any(), 'Rate limited') },
}), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  if (a.type !== 'image') fail(400, 'NOT_AN_IMAGE', 'Only photos can be enhanced')
  // Decoding a picture is not free, so cap it like the other heavy routes: a user editing
  // flat out taps this a few times a minute, not sixty.
  if (!hit(`enhance:${currentUser(c).id}`, 60, 60_000).ok) fail(429, 'RATE_LIMITED', 'Too many enhance requests. Try again in a minute.')
  const loc = await getLocation(a.storageLocationId)
  // Prefer the unedited preview derivative: the histogram of a downsized picture has the
  // same shape, and this avoids decoding a 50MP original on every tap.
  const rel = derivativeFor(a, 'preview', true)
  const img = rel ? await loadImage(absPath(loc, rel), 'image/webp') : await loadImage(absPath(loc, a.originalPath), a.mimeType)
  const { data, info } = await img.resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return c.json(autoEnhance(imageStats(data, info.channels)), 200)
})

assetRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/edited', tags: ['Edits'], security: secured, summary: 'Download the edited photo as a full-size JPEG',
  request: { params: IdParam }, responses: { 200: { description: 'JPEG', content: { 'image/jpeg': { schema: z.string().openapi({ format: 'binary' }) } } }, ...errors },
}), async (c) => {
  const a = await getViewableAsset(c, c.req.valid('param').id)
  if (a.type !== 'image' || !a.edits) fail(404, 'NOT_EDITED', 'This photo has no edits')
  const loc = await getLocation(a.storageLocationId)
  const img = await applyEdits(await loadImage(absPath(loc, a.originalPath), a.mimeType), EditsSchema.parse(a.edits))
  const buf = await img.jpeg({ quality: 92, mozjpeg: true }).toBuffer()
  const stem = a.originalFilename.replace(/\.[^.]+$/, '')
  return new Response(new Uint8Array(buf), { headers: {
    'content-type': 'image/jpeg', 'content-length': String(buf.length), 'cache-control': 'private, no-cache',
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${stem}-edited.jpg`)}`,
  } })
})

/** Shared by the signed-in and public-link endpoints. A copy made by an older version is used while it exists. */
export async function servePlayback(c: Ctx, a: Asset) {
  const loc = await getLocation(a.storageLocationId)
  if (a.encodedVideoPath) {
    const enc = absPath(loc, a.encodedVideoPath)
    if (await storedExists(enc)) return serveFile(c, enc, 'video/mp4', { cache: 'private, max-age=86400' })
  }
  return serveFile(c, absPath(loc, a.originalPath), a.mimeType, { cache: 'private, max-age=86400' })
}

assetRoutes.openapi(createRoute({
  method: 'post', path: '/assets/download', tags, security: secured, summary: 'Download several originals as a ZIP (JSON body or form field "ids", comma separated)',
  responses: { 200: { description: 'ZIP archive', content: { 'application/zip': { schema: z.string().openapi({ format: 'binary' }) } } }, ...errors },
}), async (c) => {
  const ct = c.req.header('content-type') ?? ''
  let ids: string[] = []
  if (ct.includes('application/json')) ids = ((await c.req.json()) as { ids?: string[] }).ids ?? []
  else ids = String((await c.req.parseBody()).ids ?? '').split(',')
  ids = ids.map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)).slice(0, 10000)
  if (!ids.length) fail(400, 'NO_IDS', 'No photos selected')
  const list = await db.select().from(schema.assets).where(and(viewableSql(await scopeOf(c)), inArray(schema.assets.id, ids)))
  const entries = await Promise.all(list.map(async (a) => ({ path: absPath(await getLocation(a.storageLocationId), a.originalPath), name: a.originalFilename, size: a.sizeBytes })))
  return zipResponse(entries, `PhotoX-${new Date().toISOString().slice(0, 10)}.zip`)
})

assetRoutes.openapi(createRoute({ method: 'post', path: '/trash/empty', tags: ['Trash'], security: secured, summary: 'Permanently delete everything in trash', responses: { 200: json(z.object({ affected: z.number() })), ...errors } }), async (c) => {
  const list = await db.select({ id: schema.assets.id }).from(schema.assets).where(and(eq(schema.assets.ownerId, currentUser(c).id), isNotNull(schema.assets.deletedAt)))
  await deleteAssetsPermanently(list.map((r) => r.id))
  return c.json({ affected: list.length }, 200)
})

assetRoutes.openapi(createRoute({ method: 'post', path: '/trash/restore-all', tags: ['Trash'], security: secured, summary: 'Restore everything in trash', responses: { 200: json(z.object({ affected: z.number() })), ...errors } }), async (c) => {
  const r = await db.update(schema.assets).set({ deletedAt: null, updatedAt: new Date() })
    .where(and(eq(schema.assets.ownerId, currentUser(c).id), isNotNull(schema.assets.deletedAt))).returning({ id: schema.assets.id })
  return c.json({ affected: r.length }, 200)
})
