import { createRoute, z } from '@hono/zod-openapi'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { db, rows, schema } from '../db'
import { currentUser, requireUser } from '../lib/auth'
import { getViewableAsset } from '../lib/access'
import { absPath, getLocation } from '../lib/storage'
import type { Ctx } from '../lib/context'
import { fail, notFound } from '../lib/errors'
import { router } from '../lib/router'
import { serveFile } from '../lib/files'
import { facesReady, invalidatePeople, pruneEmptyPeople } from '../media/faces'
import { body, errors, IdParam, json, OkSchema, secured } from './schemas'
import { TimelineAsset, timelineCols, toTimeline } from './timeline'

/**
 * People (face grouping). Everything here is scoped to the signed-in person's own library: a Duo
 * partner's photos are never grouped into your People, and the Locked folder is never scanned at all,
 * so there is nothing of anybody else's to leak.
 */
export const peopleRoutes = router()
for (const p of ['/people', '/people/*', '/faces/*']) peopleRoutes.use(p, requireUser)

const tags = ['People']
const a = schema.assets, f = schema.faces, pe = schema.people

/** Only items really in the library count towards a person (not trashed, never locked). */
const liveFaces = (uid: string) => sql`${f.ownerId} = ${uid} and exists (
  select 1 from assets where assets.id = ${f.assetId} and assets.deleted_at is null and assets.is_locked = false)`

const PersonSchema = z.object({
  id: z.string().uuid(),
  name: z.string().nullable().openapi({ description: 'Null until someone names them' }),
  isHidden: z.boolean(),
  coverFaceId: z.string().uuid().nullable().openapi({ description: 'Show it with /faces/{coverFaceId}/thumbnail' }),
  faceCount: z.number(),
  photoCount: z.number(),
}).openapi('Person')

const PeopleList = z.object({
  enabled: z.boolean().openapi({ description: 'False when an admin has not switched face grouping on; the list is then empty' }),
  people: z.array(PersonSchema),
  unassignedFaces: z.number().openapi({ description: 'Faces found that do not belong to anyone yet' }),
}).openapi('PeopleList')

/** People with their counts, named ones first and then by how often they appear. */
async function listPeople(uid: string, opts: { includeHidden?: boolean; ids?: string[] } = {}) {
  const list = await rows<{ id: string; name: string | null; is_hidden: boolean; cover_face_id: string | null; faces: number; photos: number }>(sql`
    select p.id, p.name, p.is_hidden, p.cover_face_id,
      count(fa.id)::int faces, count(distinct fa.asset_id)::int photos
    from people p
    left join faces fa on fa.person_id = p.id
      and exists (select 1 from assets s where s.id = fa.asset_id and s.deleted_at is null and s.is_locked = false)
    where p.owner_id = ${uid}
      ${opts.includeHidden ? sql`` : sql`and p.is_hidden = false`}
      ${opts.ids ? sql`and p.id in ${opts.ids}` : sql``}
    group by p.id
    having count(fa.id) > 0
    order by (p.name is null), count(distinct fa.asset_id) desc, p.created_at asc`)
  return list.map((r) => ({
    id: r.id, name: r.name, isHidden: r.is_hidden, coverFaceId: r.cover_face_id, faceCount: r.faces, photoCount: r.photos,
  }))
}

peopleRoutes.openapi(createRoute({
  method: 'get', path: '/people', tags, security: secured, summary: 'The people found in your photos',
  description: 'Face grouping is opt-in. While it is off this returns enabled:false and no people.',
  request: { query: z.object({ includeHidden: z.enum(['true', 'false']).optional() }) },
  responses: { 200: json(PeopleList), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const enabled = await facesReady()
  if (!enabled) return c.json({ enabled, people: [], unassignedFaces: 0 }, 200)
  const people = await listPeople(uid, { includeHidden: c.req.valid('query').includeHidden === 'true' })
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(f).where(and(isNull(f.personId), sql`${liveFaces(uid)}`))
  return c.json({ enabled, people, unassignedFaces: n }, 200)
})

const ownPerson = async (c: Ctx, id: string) => {
  const [p] = await db.select().from(pe).where(and(eq(pe.id, id), eq(pe.ownerId, currentUser(c).id)))
  if (!p) notFound('Person')
  return p!
}

peopleRoutes.openapi(createRoute({
  method: 'get', path: '/people/{id}', tags, security: secured, summary: 'One person',
  request: { params: IdParam }, responses: { 200: json(PersonSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const p = await ownPerson(c, c.req.valid('param').id)
  const [one] = await listPeople(uid, { includeHidden: true, ids: [p.id] })
  return c.json(one ?? { id: p.id, name: p.name, isHidden: p.isHidden, coverFaceId: p.coverFaceId, faceCount: 0, photoCount: 0 }, 200)
})

const PersonPatch = z.object({
  name: z.string().trim().max(100).nullable().optional().openapi({ description: 'Empty or null clears the name' }),
  isHidden: z.boolean().optional(),
  coverFaceId: z.string().uuid().optional().openapi({ description: 'A face that already belongs to this person' }),
}).openapi('PersonPatch')

peopleRoutes.openapi(createRoute({
  method: 'patch', path: '/people/{id}', tags, security: secured, summary: 'Name, hide or re-cover a person',
  request: { params: IdParam, body: body(PersonPatch) }, responses: { 200: json(PersonSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const p = await ownPerson(c, c.req.valid('param').id)
  const b = c.req.valid('json')
  if (b.coverFaceId) {
    const [face] = await db.select({ id: f.id }).from(f).where(and(eq(f.id, b.coverFaceId), eq(f.personId, p.id)))
    if (!face) fail(400, 'NOT_THEIR_FACE', 'That face does not belong to this person')
  }
  await db.update(pe).set({
    name: b.name === undefined ? undefined : (b.name?.trim() || null),
    isHidden: b.isHidden, coverFaceId: b.coverFaceId, updatedAt: new Date(),
  }).where(eq(pe.id, p.id))
  const [one] = await listPeople(uid, { includeHidden: true, ids: [p.id] })
  return c.json(one ?? { id: p.id, name: b.name ?? p.name, isHidden: b.isHidden ?? p.isHidden, coverFaceId: b.coverFaceId ?? p.coverFaceId, faceCount: 0, photoCount: 0 }, 200)
})

peopleRoutes.openapi(createRoute({
  method: 'post', path: '/people/{id}/merge', tags, security: secured,
  summary: 'Merge this person into another one (their faces move across and this person goes away)',
  request: { params: IdParam, body: body(z.object({ intoId: z.string().uuid() }).openapi('PersonMerge')) },
  responses: { 200: json(PersonSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const from = await ownPerson(c, c.req.valid('param').id)
  const into = await ownPerson(c, c.req.valid('json').intoId)
  if (from.id === into.id) fail(400, 'SAME_PERSON', 'That is the same person')
  await db.update(f).set({ personId: into.id }).where(eq(f.personId, from.id))
  // The merged-away person keeps the name only if the target had none.
  await db.update(pe).set({ name: into.name ?? from.name, coverFaceId: into.coverFaceId ?? from.coverFaceId, updatedAt: new Date() }).where(eq(pe.id, into.id))
  await db.delete(pe).where(eq(pe.id, from.id))
  invalidatePeople(uid)
  const [one] = await listPeople(uid, { includeHidden: true, ids: [into.id] })
  return c.json(one!, 200)
})

peopleRoutes.openapi(createRoute({
  method: 'get', path: '/people/{id}/assets', tags, security: secured, summary: 'Photos this person is in, newest first',
  request: { params: IdParam, query: z.object({
    limit: z.coerce.number().int().min(1).max(1000).default(200),
    cursor: z.coerce.number().int().min(0).default(0).openapi({ description: 'Offset returned as nextCursor by the previous page' }),
  }) },
  responses: { 200: json(z.object({ items: z.array(TimelineAsset), total: z.number(), nextCursor: z.number().nullable() }).openapi('PersonAssets')), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const p = await ownPerson(c, c.req.valid('param').id)
  const q = c.req.valid('query')
  const where = and(
    eq(a.ownerId, uid), isNull(a.deletedAt), eq(a.isLocked, false), eq(a.isLiveMotion, false),
    sql`exists (select 1 from faces where faces.asset_id = ${a.id} and faces.person_id = ${p.id})`,
  )
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(a).where(where)
  const list = await db.select(timelineCols).from(a).where(where).orderBy(desc(a.takenAt), desc(a.id)).limit(q.limit).offset(q.cursor)
  const next = q.cursor + list.length
  return c.json({ items: list.map((r) => toTimeline(r, uid)), total: n, nextCursor: next < n ? next : null }, 200)
})

// ---------- faces ----------

const FaceSchema = z.object({
  id: z.string().uuid(),
  assetId: z.string().uuid(),
  personId: z.string().uuid().nullable(),
  personName: z.string().nullable(),
  /** Fractions of the photo's width/height, so they can be drawn at any size. */
  x: z.number(), y: z.number(), w: z.number(), h: z.number(),
  score: z.number(),
}).openapi('AssetFace')

peopleRoutes.openapi(createRoute({
  method: 'get', path: '/assets/{id}/faces', tags, security: secured, summary: 'The faces found in one photo, as boxes 0..1 with whoever they belong to',
  request: { params: IdParam }, responses: { 200: json(z.array(FaceSchema)), ...errors },
}), async (c) => {
  const asset = await getViewableAsset(c, c.req.valid('param').id)
  // Only the owner's own People exist, so a partner's photo shows no faces.
  if (!asset.owned || !(await facesReady())) return c.json([], 200)
  const list = await db.select({
    id: f.id, assetId: f.assetId, personId: f.personId, personName: pe.name, x: f.x, y: f.y, w: f.w, h: f.h, score: f.score,
  }).from(f).leftJoin(pe, eq(pe.id, f.personId)).where(eq(f.assetId, asset.id)).orderBy(desc(f.w))
  return c.json(list.map((r) => ({ ...r, personName: r.personName ?? null })), 200)
})

async function ownFace(c: Ctx, id: string) {
  const [row] = await db.select().from(f).where(and(eq(f.id, id), eq(f.ownerId, currentUser(c).id)))
  if (!row) notFound('Face')
  return row!
}

peopleRoutes.openapi(createRoute({
  method: 'get', path: '/faces/{id}/thumbnail', tags, security: secured, summary: 'The square crop of one face, WebP',
  request: { params: IdParam }, responses: { 200: { description: 'Image', content: { 'image/webp': { schema: z.string().openapi({ format: 'binary' }) } } }, ...errors },
}), async (c) => {
  const face = await ownFace(c, c.req.valid('param').id)
  if (!face.thumbPath) notFound('Face thumbnail')
  const [asset] = await db.select({ loc: a.storageLocationId }).from(a).where(eq(a.id, face.assetId))
  if (!asset) notFound('Face thumbnail')
  const loc = await getLocation(asset.loc)
  return serveFile(c, absPath(loc, face.thumbPath!), 'image/webp', { cache: 'private, max-age=2592000' })
})

const AssignBody = z.object({
  personId: z.string().uuid().optional().openapi({ description: 'An existing person of yours' }),
  name: z.string().trim().min(1).max(100).optional().openapi({ description: 'Start a new person with this name instead' }),
}).openapi('FaceAssign')

peopleRoutes.openapi(createRoute({
  method: 'put', path: '/faces/{id}/person', tags, security: secured, summary: 'Say who a face is (an existing person, or a new one)',
  description: 'Set by hand, so later grouping runs leave this face where you put it.',
  request: { params: IdParam, body: body(AssignBody) }, responses: { 200: json(FaceSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const face = await ownFace(c, c.req.valid('param').id)
  const b = c.req.valid('json')
  if (!b.personId && !b.name) fail(400, 'NO_PERSON', 'Give a personId or a name for a new person')
  let personId = b.personId
  if (personId) {
    await ownPerson(c, personId)
  } else {
    const [made] = await db.insert(pe).values({ ownerId: uid, name: b.name!.trim() }).returning({ id: pe.id })
    personId = made!.id
    await db.update(pe).set({ coverFaceId: face.id }).where(eq(pe.id, personId))
  }
  // Putting a face back with someone cancels an earlier "not them".
  await db.delete(schema.faceRejections).where(and(eq(schema.faceRejections.faceId, face.id), eq(schema.faceRejections.personId, personId)))
  await db.update(f).set({ personId, isConfirmed: true }).where(eq(f.id, face.id))
  await pruneEmptyPeople(uid)
  invalidatePeople(uid)
  const [row] = await db.select({
    id: f.id, assetId: f.assetId, personId: f.personId, personName: pe.name, x: f.x, y: f.y, w: f.w, h: f.h, score: f.score,
  }).from(f).leftJoin(pe, eq(pe.id, f.personId)).where(eq(f.id, face.id))
  return c.json({ ...row!, personName: row!.personName ?? null }, 200)
})

peopleRoutes.openapi(createRoute({
  method: 'delete', path: '/faces/{id}/person', tags, security: secured, summary: 'This is not them: take a face out of its person',
  description: 'Remembered, so neither automatic matching nor a later grouping run puts it back.',
  request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const face = await ownFace(c, c.req.valid('param').id)
  if (!face.personId) return c.json({ ok: true }, 200)
  await db.insert(schema.faceRejections).values({ faceId: face.id, personId: face.personId }).onConflictDoNothing()
  await db.update(pe).set({ coverFaceId: null }).where(and(eq(pe.id, face.personId), eq(pe.coverFaceId, face.id)))
  await db.update(f).set({ personId: null, isConfirmed: true }).where(eq(f.id, face.id))
  await pruneEmptyPeople(uid)
  invalidatePeople(uid)
  return c.json({ ok: true }, 200)
})

/** Person ids an owner's photo search may filter by (used by routes/search.ts). */
export const personFilterSql = (personId: string) => sql`exists (select 1 from faces where faces.asset_id = ${a.id} and faces.person_id = ${personId})`

/** People whose name matches a search word. */
export async function peopleMatching(uid: string, word: string): Promise<string[]> {
  const like = `%${word.replace(/[\\%_]/g, (m) => '\\' + m)}%`
  const list = await db.select({ id: pe.id }).from(pe).where(and(eq(pe.ownerId, uid), sql`${pe.name} ilike ${like}`))
  return list.map((r) => r.id)
}

/** Named people for the search filter chips. */
export async function peopleSuggestions(uid: string) {
  const list = await listPeople(uid)
  return list.filter((p) => p.name).map((p) => ({ value: p.id, label: p.name!, count: p.photoCount, coverFaceId: p.coverFaceId }))
}
