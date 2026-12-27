import { mkdir, readdir } from 'node:fs/promises'
import { router } from '../../lib/router'
import { dirname, join } from 'node:path'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db, rows, schema } from '../../db'
import { audit } from '../../lib/audit'
import type { AppEnv } from '../../lib/context'
import { fail, notFound } from '../../lib/errors'
import {
  blockDevices, checkWritable, diskUsage, getLocations, invalidateLocations, isInside, listMounts, normalizeLocationPath, raidStatus,
  setDefaultLocation, validateNewLocationPath,
} from '../../lib/storage'
import { enqueue, hasActiveJob } from '../../jobs/queue'
import { body, errors, IdParam, json, OkSchema, secured } from '../schemas'

export const adminStorageRoutes = router()
const tags = ['Admin: Storage']

const Disk = z.object({ totalBytes: z.number(), freeBytes: z.number(), usedBytes: z.number() }).nullable()
const Location = z.object({
  id: z.string().uuid(), name: z.string(), path: z.string(), isDefault: z.boolean(), online: z.boolean(), writable: z.boolean(),
  assetCount: z.number(), bytes: z.number(), disk: Disk, createdAt: z.string(),
}).openapi('StorageLocation')

const StorageOverview = z.object({
  locations: z.array(Location),
  raid: z.object({ available: z.boolean(), arrays: z.array(z.any()) }),
  mounts: z.array(z.object({ device: z.string(), mountPoint: z.string(), fsType: z.string(), readOnly: z.boolean(), totalBytes: z.number(), freeBytes: z.number() })),
  blockDevices: z.array(z.any()),
  move: z.object({ jobId: z.number(), status: z.string(), progress: z.any().nullable(), error: z.string().nullable() }).nullable(),
  dedup: z.object({
    savedBytes: z.number().openapi({ description: 'Space saved because identical files are stored once (sum of all items minus distinct files)' }),
    sharedFiles: z.number().openapi({ description: 'Stored files used by more than one item' }),
    pendingGroups: z.number().openapi({ description: 'Identical files still stored more than once (run "Merge identical files")' }),
    job: z.object({ jobId: z.number(), status: z.string(), progress: z.any().nullable(), error: z.string().nullable() }).nullable(),
  }),
}).openapi('StorageOverview')

adminStorageRoutes.openapi(createRoute({ method: 'get', path: '/admin/storage', tags, security: secured, summary: 'Drives, RAID health and library locations', responses: { 200: json(StorageOverview), ...errors } }), async (c) => {
  invalidateLocations()
  const locs = await getLocations()
  const usage = await rows<any>(sql`select storage_location_id id, count(*)::int n, coalesce(sum(size_bytes),0)::float8 b from assets group by 1`)
  const map = new Map(usage.map((u) => [u.id, u]))
  const locations = await Promise.all(locs.map(async (l) => {
    const disk = await diskUsage(l.path)
    return {
      id: l.id, name: l.name, path: l.path, isDefault: l.isDefault, online: !!disk, writable: disk ? await checkWritable(l.path) : false,
      assetCount: map.get(l.id)?.n ?? 0, bytes: Number(map.get(l.id)?.b ?? 0), disk, createdAt: l.createdAt.toISOString(),
    }
  }))
  const [mv] = await db.select().from(schema.jobs).where(eq(schema.jobs.type, 'storage.move')).orderBy(desc(schema.jobs.id)).limit(1)
  const [dj] = await db.select().from(schema.jobs).where(eq(schema.jobs.type, 'storage.dedupe')).orderBy(desc(schema.jobs.id)).limit(1)
  const [d] = await rows<{ total: number; distinct_bytes: number; shared: number }>(sql`select
      coalesce(sum(n * b), 0)::float8 total, coalesce(sum(b), 0)::float8 distinct_bytes, count(*) filter (where n > 1)::int shared
    from (select count(*) n, max(size_bytes) b from assets group by storage_location_id, original_path) f`)
  const [p] = await rows<{ n: number }>(sql`select count(*)::int n from (select 1 from assets group by checksum, storage_location_id having count(distinct original_path) > 1) g`)
  const job = (j: typeof mv) => (j ? { jobId: j.id, status: j.status, progress: j.progress ?? null, error: j.error?.split('\n')[0] ?? null } : null)
  return c.json({
    locations, raid: await raidStatus(), mounts: await listMounts(), blockDevices: await blockDevices(),
    move: job(mv),
    dedup: { savedBytes: Math.max(0, d.total - d.distinct_bytes), sharedFiles: d.shared, pendingGroups: p.n, job: job(dj) },
  }, 200)
})

adminStorageRoutes.openapi(createRoute({
  method: 'post', path: '/admin/storage/dedupe', tags, security: secured,
  summary: 'Merge identical files: items with the same content point at one stored copy, the extra copies are deleted',
  responses: { 200: json(z.object({ jobId: z.number() })), ...errors },
}), async (c) => {
  if (await hasActiveJob('storage.dedupe')) fail(409, 'ALREADY_RUNNING', 'A merge is already running')
  const jobId = await enqueue('storage.dedupe', {}, { priority: -1, maxAttempts: 1 })
  await audit(c, 'storage.dedupe.start', { targetType: 'storage' })
  return c.json({ jobId }, 200)
})

adminStorageRoutes.openapi(createRoute({
  method: 'get', path: '/admin/storage/browse', tags, security: secured, summary: 'List sub-folders (folder picker for adding a location)',
  request: { query: z.object({ path: z.string().default('/') }) },
  responses: { 200: json(z.object({ path: z.string(), parent: z.string().nullable(), dirs: z.array(z.string()) }).openapi('BrowseResult')), ...errors },
}), async (c) => {
  const p = normalizeLocationPath(c.req.valid('query').path)
  let dirs: string[] = []
  try {
    dirs = (await readdir(p, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort().slice(0, 500)
  } catch { fail(400, 'NOT_READABLE', `Cannot read ${p}`) }
  const parent = dirname(p) === p ? null : dirname(p)
  return c.json({ path: p, parent, dirs }, 200)
})

adminStorageRoutes.openapi(createRoute({
  method: 'post', path: '/admin/storage/locations', tags, security: secured, summary: 'Add a storage location (a folder on a mounted drive)',
  request: { body: body(z.object({ name: z.string().trim().min(1).max(100), path: z.string().min(1), create: z.boolean().default(true), makeDefault: z.boolean().default(false) }).openapi('AddLocationRequest')) },
  responses: { 201: json(OkSchema), ...errors },
}), async (c) => {
  const b = c.req.valid('json')
  const err = validateNewLocationPath(b.path)
  if (err) fail(400, 'INVALID_PATH', err)
  const path = normalizeLocationPath(b.path)
  for (const l of await getLocations()) if (isInside(path, l.path)) fail(400, 'OVERLAPS', `Overlaps existing location "${l.name}" (${l.path})`)
  if (b.create) await mkdir(path, { recursive: true }).catch(() => {})
  if (!(await checkWritable(path))) fail(400, 'NOT_WRITABLE', `PhotoX cannot write to ${path}. Check the drive is mounted and shared with the container.`)
  const [loc] = await db.insert(schema.storageLocations).values({ name: b.name, path }).returning()
  invalidateLocations()
  if (b.makeDefault) await setDefaultLocation(loc.id)
  await audit(c, 'admin.storage.location_added', { targetType: 'storage', targetId: loc.id, details: { path } })
  return c.json({ ok: true }, 201)
})

adminStorageRoutes.openapi(createRoute({
  method: 'patch', path: '/admin/storage/locations/{id}', tags, security: secured, summary: 'Rename / make default for new uploads',
  request: { params: IdParam, body: body(z.object({ name: z.string().trim().min(1).max(100).optional(), isDefault: z.literal(true).optional() })) },
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const { id } = c.req.valid('param')
  const b = c.req.valid('json')
  const loc = (await getLocations()).find((l) => l.id === id)
  if (!loc) notFound('Location')
  if (b.name) await db.update(schema.storageLocations).set({ name: b.name }).where(eq(schema.storageLocations.id, id))
  if (b.isDefault) {
    if (!(await checkWritable(loc!.path))) fail(400, 'NOT_WRITABLE', 'That location is not writable')
    await setDefaultLocation(id)
  }
  invalidateLocations()
  await audit(c, 'admin.storage.location_updated', { targetType: 'storage', targetId: id, details: b })
  return c.json({ ok: true }, 200)
})

adminStorageRoutes.openapi(createRoute({ method: 'delete', path: '/admin/storage/locations/{id}', tags, security: secured, summary: 'Remove an empty location', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const { id } = c.req.valid('param')
  const loc = (await getLocations()).find((l) => l.id === id)
  if (!loc) notFound('Location')
  if (loc!.isDefault) fail(400, 'IS_DEFAULT', 'Make another location the default first')
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.assets).where(eq(schema.assets.storageLocationId, id))
  if (r.n > 0) fail(400, 'NOT_EMPTY', `Location still holds ${r.n} items. Move them first.`)
  await db.delete(schema.storageLocations).where(eq(schema.storageLocations.id, id))
  invalidateLocations()
  await audit(c, 'admin.storage.location_removed', { targetType: 'storage', targetId: id, details: { path: loc!.path } })
  return c.json({ ok: true }, 200)
})

adminStorageRoutes.openapi(createRoute({
  method: 'post', path: '/admin/storage/move', tags, security: secured, summary: 'Move the whole library from one location to another (background, verified copy)',
  request: { body: body(z.object({ fromId: z.string().uuid(), toId: z.string().uuid(), deleteSource: z.boolean().default(false), makeDefault: z.boolean().default(true) }).openapi('MoveLibraryRequest')) },
  responses: { 200: json(z.object({ jobId: z.number() })), ...errors },
}), async (c) => {
  const b = c.req.valid('json')
  if (b.fromId === b.toId) fail(400, 'SAME_LOCATION', 'Choose two different locations')
  const locs = await getLocations()
  const from = locs.find((l) => l.id === b.fromId), to = locs.find((l) => l.id === b.toId)
  if (!from || !to) notFound('Location')
  if (await hasActiveJob('storage.move')) fail(409, 'MOVE_RUNNING', 'A move is already in progress')
  if (!(await checkWritable(to!.path))) fail(400, 'NOT_WRITABLE', `Cannot write to ${to!.path}`)
  if (b.makeDefault) await setDefaultLocation(to!.id)
  const jobId = await enqueue('storage.move', { fromId: from!.id, toId: to!.id, deleteSource: b.deleteSource }, { maxAttempts: 3 })
  await audit(c, 'admin.storage.move_started', { targetType: 'storage', targetId: to!.id, details: { from: from!.path, to: to!.path, deleteSource: b.deleteSource } })
  return c.json({ jobId }, 200)
})
