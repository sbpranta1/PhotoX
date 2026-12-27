import { createRoute, z } from '@hono/zod-openapi'
import { router } from '../lib/router'
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import { db, rows, schema } from '../db'
import { albumRole, type AlbumRole } from '../lib/access'
import { audit } from '../lib/audit'
import { currentUser, requireUser } from '../lib/auth'
import type { Ctx } from '../lib/context'
import { fail, notFound } from '../lib/errors'
import { body, errors, IdParam, isoLocal, json, OkSchema, secured } from './schemas'

export const albumRoutes = router()
albumRoutes.use('/albums', requireUser)
albumRoutes.use('/albums/*', requireUser)
albumRoutes.use('/users/directory', requireUser)
const tags = ['Albums']

const AlbumSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string().nullable(),
  coverAssetId: z.string().uuid().nullable(),
  assetCount: z.number(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ownerId: z.string().uuid(),
  ownerName: z.string(),
  role: z.enum(['owner', 'contributor', 'viewer']).openapi({ description: 'Your access to this album' }),
  memberCount: z.number(),
  sharedLinkCount: z.number(),
}).openapi('Album')

/** Albums the user owns or was invited to (optionally one). */
async function listAlbums(uid: string, opts: { albumId?: string; filter?: 'all' | 'owned' | 'shared' } = {}) {
  const f = opts.filter ?? 'all'
  const access = f === 'owned' ? sql`al.owner_id = ${uid}`
    : f === 'shared' ? sql`me.user_id is not null and al.owner_id <> ${uid}`
      : sql`(al.owner_id = ${uid} or me.user_id is not null)`
  const r = await rows<any>(sql`
    select al.id, al.title, al.description, al.created_at, al.updated_at, al.owner_id, u.name as owner_name, me.role as my_role,
      count(s.id)::int as asset_count, min(s.taken_at)::text as start_date, max(s.taken_at)::text as end_date,
      (select count(*)::int from album_members m2 where m2.album_id = al.id) as member_count,
      (select count(*)::int from shared_links l where l.album_id = al.id and (l.expires_at is null or l.expires_at > now())) as link_count,
      coalesce(al.cover_asset_id, (
        select s2.id from album_assets aa2 join assets s2 on s2.id = aa2.asset_id
        where aa2.album_id = al.id and s2.deleted_at is null and s2.is_live_motion = false order by s2.taken_at desc limit 1
      )) as cover_asset_id
    from albums al
    join users u on u.id = al.owner_id
    left join album_members me on me.album_id = al.id and me.user_id = ${uid}
    left join album_assets aa on aa.album_id = al.id
    left join assets s on s.id = aa.asset_id and s.deleted_at is null and s.is_live_motion = false
    where ${access} ${opts.albumId ? sql`and al.id = ${opts.albumId}` : sql``}
    group by al.id, u.name, me.role
    order by al.updated_at desc`)
  const iso = (v: any) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString())
  return r.map((x) => ({
    id: x.id, title: x.title, description: x.description, coverAssetId: x.cover_asset_id ?? null, assetCount: Number(x.asset_count),
    startDate: x.start_date ? isoLocal(x.start_date) : null, endDate: x.end_date ? isoLocal(x.end_date) : null,
    createdAt: iso(x.created_at), updatedAt: iso(x.updated_at), ownerId: x.owner_id, ownerName: x.owner_name ?? '',
    role: (x.owner_id === uid ? 'owner' : x.my_role) as AlbumRole, memberCount: Number(x.member_count), sharedLinkCount: Number(x.link_count),
  }))
}

/** Load an album and check the caller has at least `need` access. */
async function albumFor(c: Ctx, id: string, need: AlbumRole) {
  const r = await albumRole(currentUser(c).id, id)
  if (!r) notFound('Album')
  const rank = { viewer: 0, contributor: 1, owner: 2 }
  if (rank[r!.role] < rank[need]) fail(403, 'FORBIDDEN', need === 'owner' ? 'Only the album owner can do that' : 'You can only view this album')
  return r!
}

async function addAssets(c: Ctx, albumId: string, ids: string[]) {
  if (!ids.length) return 0
  // Only your own photos can go into an album (shared or not).
  const own = await db.select({ id: schema.assets.id }).from(schema.assets).where(and(eq(schema.assets.ownerId, currentUser(c).id), eq(schema.assets.isLocked, false), inArray(schema.assets.id, ids)))
  if (!own.length) return 0
  const r = await db.insert(schema.albumAssets).values(own.map((a) => ({ albumId, assetId: a.id }))).onConflictDoNothing().returning()
  await db.update(schema.albums).set({ updatedAt: new Date() }).where(eq(schema.albums.id, albumId))
  return r.length
}

albumRoutes.openapi(createRoute({
  method: 'get', path: '/albums', tags, security: secured, summary: 'My albums and albums shared with me',
  request: { query: z.object({ filter: z.enum(['all', 'owned', 'shared']).default('all') }) },
  responses: { 200: json(z.array(AlbumSchema)), ...errors },
}), async (c) => c.json(await listAlbums(currentUser(c).id, { filter: c.req.valid('query').filter }), 200))

albumRoutes.openapi(createRoute({
  method: 'post', path: '/albums', tags, security: secured, summary: 'Create an album',
  request: { body: body(z.object({ title: z.string().trim().max(200).default(''), description: z.string().max(2000).optional(), assetIds: z.array(z.string().uuid()).max(5000).optional() }).openapi('CreateAlbumRequest')) },
  responses: { 201: json(AlbumSchema), ...errors },
}), async (c) => {
  const b = c.req.valid('json')
  const [al] = await db.insert(schema.albums).values({ ownerId: currentUser(c).id, title: b.title || 'Untitled', description: b.description }).returning()
  await addAssets(c, al.id, b.assetIds ?? [])
  return c.json((await listAlbums(currentUser(c).id, { albumId: al.id }))[0], 201)
})

albumRoutes.openapi(createRoute({ method: 'get', path: '/albums/{id}', tags, security: secured, summary: 'Album details', request: { params: IdParam }, responses: { 200: json(AlbumSchema), ...errors } }), async (c) => {
  const { album } = await albumFor(c, c.req.valid('param').id, 'viewer')
  return c.json((await listAlbums(currentUser(c).id, { albumId: album.id }))[0], 200)
})

albumRoutes.openapi(createRoute({
  method: 'patch', path: '/albums/{id}', tags, security: secured, summary: 'Rename / set cover (owner only)',
  request: { params: IdParam, body: body(z.object({ title: z.string().trim().min(1).max(200).optional(), description: z.string().max(2000).nullable().optional(), coverAssetId: z.string().uuid().nullable().optional() }).openapi('UpdateAlbumRequest')) },
  responses: { 200: json(AlbumSchema), ...errors },
}), async (c) => {
  const { album: al } = await albumFor(c, c.req.valid('param').id, 'owner')
  const b = c.req.valid('json')
  if (b.coverAssetId) {
    const [inAlbum] = await db.select().from(schema.albumAssets).where(and(eq(schema.albumAssets.albumId, al.id), eq(schema.albumAssets.assetId, b.coverAssetId)))
    if (!inAlbum) fail(400, 'NOT_IN_ALBUM', 'Cover photo must be in the album')
  }
  await db.update(schema.albums).set({ title: b.title, description: b.description, coverAssetId: b.coverAssetId, updatedAt: new Date() }).where(eq(schema.albums.id, al.id))
  return c.json((await listAlbums(currentUser(c).id, { albumId: al.id }))[0], 200)
})

albumRoutes.openapi(createRoute({ method: 'delete', path: '/albums/{id}', tags, security: secured, summary: 'Delete album (photos are kept; owner only)', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const { album: al } = await albumFor(c, c.req.valid('param').id, 'owner')
  await db.delete(schema.albums).where(eq(schema.albums.id, al.id))
  return c.json({ ok: true }, 200)
})

const IdsBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000) }).openapi('AssetIdsRequest')

albumRoutes.openapi(createRoute({ method: 'post', path: '/albums/{id}/assets', tags, security: secured, summary: 'Add your photos to an album (owner or contributor)', request: { params: IdParam, body: body(IdsBody) }, responses: { 200: json(z.object({ affected: z.number() })), ...errors } }), async (c) => {
  const { album: al } = await albumFor(c, c.req.valid('param').id, 'contributor')
  return c.json({ affected: await addAssets(c, al.id, c.req.valid('json').ids) }, 200)
})

albumRoutes.openapi(createRoute({
  method: 'post', path: '/albums/{id}/assets/remove', tags, security: secured,
  summary: 'Remove photos from album (owner: any; contributor: only their own)',
  request: { params: IdParam, body: body(IdsBody) }, responses: { 200: json(z.object({ affected: z.number() })), ...errors },
}), async (c) => {
  const { album: al, role } = await albumFor(c, c.req.valid('param').id, 'contributor')
  let ids = c.req.valid('json').ids
  if (role !== 'owner') {
    const mine = await db.select({ id: schema.assets.id }).from(schema.assets).where(and(eq(schema.assets.ownerId, currentUser(c).id), eq(schema.assets.isLocked, false), inArray(schema.assets.id, ids)))
    ids = mine.map((m) => m.id)
    if (!ids.length) return c.json({ affected: 0 }, 200)
  }
  const r = await db.delete(schema.albumAssets).where(and(eq(schema.albumAssets.albumId, al.id), inArray(schema.albumAssets.assetId, ids))).returning()
  if (al.coverAssetId && ids.includes(al.coverAssetId)) await db.update(schema.albums).set({ coverAssetId: null }).where(eq(schema.albums.id, al.id))
  return c.json({ affected: r.length }, 200)
})

// ---------- Members (family sharing) ----------

const Member = z.object({ userId: z.string().uuid(), name: z.string(), email: z.string(), role: z.enum(['viewer', 'contributor']), addedAt: z.string() }).openapi('AlbumMember')
const Directory = z.object({ id: z.string().uuid(), name: z.string(), email: z.string() }).openapi('DirectoryUser')

albumRoutes.openapi(createRoute({ method: 'get', path: '/users/directory', tags: ['Users'], security: secured, summary: 'Other people on this server (to share albums with)', responses: { 200: json(z.array(Directory)), ...errors } }), async (c) => {
  const list = await db.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users)
    .where(and(eq(schema.users.status, 'active'), ne(schema.users.id, currentUser(c).id))).orderBy(asc(schema.users.name))
  return c.json(list, 200)
})

async function members(albumId: string) {
  const list = await db.select({ m: schema.albumMembers, name: schema.users.name, email: schema.users.email })
    .from(schema.albumMembers).innerJoin(schema.users, eq(schema.users.id, schema.albumMembers.userId))
    .where(eq(schema.albumMembers.albumId, albumId)).orderBy(asc(schema.users.name))
  return list.map(({ m, name, email }) => ({ userId: m.userId, name, email, role: m.role, addedAt: m.addedAt.toISOString() }))
}

albumRoutes.openapi(createRoute({ method: 'get', path: '/albums/{id}/members', tags, security: secured, summary: 'Who this album is shared with', request: { params: IdParam }, responses: { 200: json(z.array(Member)), ...errors } }), async (c) => {
  const { album } = await albumFor(c, c.req.valid('param').id, 'viewer')
  return c.json(await members(album.id), 200)
})

albumRoutes.openapi(createRoute({
  method: 'post', path: '/albums/{id}/members', tags, security: secured, summary: 'Share the album with people on this server (owner only)',
  request: { params: IdParam, body: body(z.object({ userIds: z.array(z.string().uuid()).min(1).max(100), role: z.enum(['viewer', 'contributor']).default('viewer') }).openapi('AddMembersRequest')) },
  responses: { 200: json(z.array(Member)), ...errors },
}), async (c) => {
  const { album } = await albumFor(c, c.req.valid('param').id, 'owner')
  const b = c.req.valid('json')
  const users = await db.select({ id: schema.users.id }).from(schema.users)
    .where(and(inArray(schema.users.id, b.userIds), eq(schema.users.status, 'active'), ne(schema.users.id, album.ownerId)))
  if (!users.length) fail(400, 'NO_USERS', 'Pick at least one other active person')
  await db.insert(schema.albumMembers).values(users.map((u) => ({ albumId: album.id, userId: u.id, role: b.role })))
    .onConflictDoUpdate({ target: [schema.albumMembers.albumId, schema.albumMembers.userId], set: { role: b.role } })
  await audit(c, 'album.shared', { targetType: 'album', targetId: album.id, details: { userIds: users.map((u) => u.id), role: b.role } })
  return c.json(await members(album.id), 200)
})

albumRoutes.openapi(createRoute({
  method: 'patch', path: '/albums/{id}/members/{userId}', tags, security: secured, summary: 'Change a member\'s role (owner only)',
  request: { params: IdParam.extend({ userId: z.string().uuid() }), body: body(z.object({ role: z.enum(['viewer', 'contributor']) })) },
  responses: { 200: json(z.array(Member)), ...errors },
}), async (c) => {
  const { id, userId } = c.req.valid('param')
  const { album } = await albumFor(c, id, 'owner')
  const r = await db.update(schema.albumMembers).set({ role: c.req.valid('json').role }).where(and(eq(schema.albumMembers.albumId, album.id), eq(schema.albumMembers.userId, userId))).returning()
  if (!r.length) notFound('Member')
  return c.json(await members(album.id), 200)
})

albumRoutes.openapi(createRoute({
  method: 'delete', path: '/albums/{id}/members/{userId}', tags, security: secured, summary: 'Stop sharing with someone (owner only). Photos they added stay theirs and leave the album.',
  request: { params: IdParam.extend({ userId: z.string().uuid() }) }, responses: { 200: json(z.array(Member)), ...errors },
}), async (c) => {
  const { id, userId } = c.req.valid('param')
  const { album } = await albumFor(c, id, 'owner')
  await removeMember(album.id, userId)
  await audit(c, 'album.unshared', { targetType: 'album', targetId: album.id, details: { userId } })
  return c.json(await members(album.id), 200)
})

albumRoutes.openapi(createRoute({ method: 'post', path: '/albums/{id}/leave', tags, security: secured, summary: 'Leave an album someone shared with you', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const { album, role } = await albumFor(c, c.req.valid('param').id, 'viewer')
  if (role === 'owner') fail(400, 'OWNER_CANNOT_LEAVE', 'You own this album; delete it instead')
  await removeMember(album.id, currentUser(c).id)
  return c.json({ ok: true }, 200)
})

/** A departing member's own photos leave the album with them (the owner can't see them any more otherwise anyway). */
async function removeMember(albumId: string, userId: string) {
  await db.delete(schema.albumMembers).where(and(eq(schema.albumMembers.albumId, albumId), eq(schema.albumMembers.userId, userId)))
  await rows(sql`delete from album_assets aa using assets s where aa.album_id = ${albumId} and s.id = aa.asset_id and s.owner_id = ${userId}`)
}

// ---------- Activity (comments and hearts) ----------

const ActivityParams = z.object({
  id: z.string().uuid().openapi({ param: { name: 'id', in: 'path' } }),
  activityId: z.string().uuid().openapi({ param: { name: 'activityId', in: 'path' } }),
})
const Activity = z.object({
  id: z.string().uuid(),
  kind: z.enum(['comment', 'like']),
  body: z.string().nullable(),
  assetId: z.string().uuid().nullable().openapi({ description: 'Null = about the whole album' }),
  user: z.object({ id: z.string().uuid(), name: z.string() }),
  createdAt: z.string(),
  mine: z.boolean(),
}).openapi('AlbumActivity')
const ActivityList = z.object({
  items: z.array(Activity),
  likes: z.number().openapi({ description: 'Hearts on the album, or on the photo when assetId is given' }),
  likedByMe: z.boolean(),
  comments: z.number(),
}).openapi('AlbumActivityList')

async function assetInAlbum(albumId: string, assetId: string) {
  const [r] = await db.select({ x: schema.albumAssets.assetId }).from(schema.albumAssets)
    .where(and(eq(schema.albumAssets.albumId, albumId), eq(schema.albumAssets.assetId, assetId)))
  if (!r) notFound('Photo')
}

async function activityList(albumId: string, uid: string, assetId?: string): Promise<z.infer<typeof ActivityList>> {
  const t = schema.albumActivity
  const scope = assetId ? eq(t.assetId, assetId) : undefined
  const list = await db.select({ a: t, name: schema.users.name }).from(t).innerJoin(schema.users, eq(schema.users.id, t.userId))
    .where(and(eq(t.albumId, albumId), scope)).orderBy(asc(t.createdAt)).limit(1000)
  const likeScope = (x: typeof list[number]) => x.a.kind === 'like' && (assetId ? x.a.assetId === assetId : x.a.assetId === null)
  return {
    items: list.map(({ a, name }) => ({ id: a.id, kind: a.kind, body: a.body, assetId: a.assetId, user: { id: a.userId, name }, createdAt: a.createdAt.toISOString(), mine: a.userId === uid })),
    likes: list.filter(likeScope).length,
    likedByMe: list.some((x) => likeScope(x) && x.a.userId === uid),
    comments: list.filter((x) => x.a.kind === 'comment').length,
  }
}

albumRoutes.openapi(createRoute({
  method: 'get', path: '/albums/{id}/activity', tags, security: secured, summary: 'Comments and hearts on the album (or one photo in it)',
  request: { params: IdParam, query: z.object({ assetId: z.string().uuid().optional() }) },
  responses: { 200: json(ActivityList), ...errors },
}), async (c) => {
  const { album } = await albumFor(c, c.req.valid('param').id, 'viewer')
  return c.json(await activityList(album.id, currentUser(c).id, c.req.valid('query').assetId), 200)
})

albumRoutes.openapi(createRoute({
  method: 'post', path: '/albums/{id}/activity', tags, security: secured, summary: 'Comment on the album or a photo in it (anyone the album is shared with)',
  request: { params: IdParam, body: body(z.object({ body: z.string().trim().min(1).max(2000), assetId: z.string().uuid().optional() }).openapi('CommentRequest')) },
  responses: { 200: json(Activity), ...errors },
}), async (c) => {
  const { album } = await albumFor(c, c.req.valid('param').id, 'viewer')
  const b = c.req.valid('json')
  if (b.assetId) await assetInAlbum(album.id, b.assetId)
  const u = currentUser(c)
  const [a] = await db.insert(schema.albumActivity).values({ albumId: album.id, userId: u.id, assetId: b.assetId ?? null, kind: 'comment', body: b.body }).returning()
  return c.json({ id: a.id, kind: a.kind, body: a.body, assetId: a.assetId, user: { id: u.id, name: u.name }, createdAt: a.createdAt.toISOString(), mine: true }, 200)
})

albumRoutes.openapi(createRoute({
  method: 'put', path: '/albums/{id}/like', tags, security: secured, summary: 'Heart (or un-heart) the album or a photo in it',
  request: { params: IdParam, body: body(z.object({ liked: z.boolean(), assetId: z.string().uuid().optional() }).openapi('LikeRequest')) },
  responses: { 200: json(ActivityList), ...errors },
}), async (c) => {
  const { album } = await albumFor(c, c.req.valid('param').id, 'viewer')
  const b = c.req.valid('json')
  const uid = currentUser(c).id
  if (b.assetId) await assetInAlbum(album.id, b.assetId)
  const t = schema.albumActivity
  if (b.liked) await db.insert(t).values({ albumId: album.id, userId: uid, assetId: b.assetId ?? null, kind: 'like' }).onConflictDoNothing()
  else await db.delete(t).where(and(eq(t.albumId, album.id), eq(t.userId, uid), eq(t.kind, 'like'), b.assetId ? eq(t.assetId, b.assetId) : sql`${t.assetId} is null`))
  return c.json(await activityList(album.id, uid, b.assetId), 200)
})

albumRoutes.openapi(createRoute({
  method: 'delete', path: '/albums/{id}/activity/{activityId}', tags, security: secured, summary: 'Delete a comment (your own, or any if you own the album)',
  request: { params: ActivityParams }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const p = c.req.valid('param')
  const { album, role } = await albumFor(c, p.id, 'viewer')
  const t = schema.albumActivity
  const uid = currentUser(c).id
  const r = await db.delete(t).where(and(eq(t.id, p.activityId), eq(t.albumId, album.id), role === 'owner' ? undefined : eq(t.userId, uid))).returning()
  if (!r.length) notFound('Comment')
  return c.json({ ok: true }, 200)
})
