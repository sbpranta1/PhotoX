/**
 * Importing a library from Google Photos or iCloud.
 *
 * Google closed full-library API access to third parties in March 2025 and Apple never had an API, so an
 * import is always archives the user downloaded themselves: Google Takeout .zip parts, Apple's "request a
 * copy of your data" parts, or simply a folder or zip of photos.
 *
 *   POST /imports                         start a session (google | apple | generic)
 *   POST /imports/{id}/archives           declare a part -> a resumable upload (the /uploads protocol)
 *   POST /imports/{id}/archives/{u}/finish  the part is complete: keep it for the import
 *   POST /imports/{id}/start              index, then import, as a background job
 *   GET  /imports/{id}/events             live progress (Server-Sent Events)
 *
 * Parts are uploaded with the same pieces, offsets and encryption as a big video (routes/uploads.ts): the
 * only difference is that a finished part lands in the import's staging area instead of the library.
 */
import { createRoute, z } from '@hono/zod-openapi'
import { and, desc, eq, sql } from 'drizzle-orm'
import { streamSSE } from 'hono/streaming'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from '../config'
import { db, schema } from '../db'
import type { ImportSession } from '../db/schema'
import { enqueue } from '../jobs/queue'
import { archiveKind, listFolder, userImportDir } from '../lib/archive'
import { currentUser, requireUser } from '../lib/auth'
import type { Ctx } from '../lib/context'
import { CHUNK_SIZE, createStaging, stagingOffset } from '../lib/cryptfile'
import { fail, notFound } from '../lib/errors'
import { safeFilename } from '../lib/files'
import { newStagingPath } from '../lib/ingest'
import {
  askCancel, dropStagedArchives, importEvents, snapshot, type ImportArchive, type ImportIssue,
} from '../lib/importer'
import { router } from '../lib/router'
import { getSettings } from '../lib/settings'
import { diskUsage, getDefaultLocation, absPath } from '../lib/storage'
import { PIECE_BYTES } from './uploads'
import { body, errors, IdParam, json, OkSchema, secured } from './schemas'

export const importRoutes = router()
importRoutes.use('/imports', requireUser)
importRoutes.use('/imports/*', requireUser)
const tags = ['Import']

/** Several huge archives at once would just fill the disk, so a person imports one library at a time. */
const MAX_OPEN_IMPORTS = 3
const MAX_PARTS = 200
/** Free space wanted before a part is accepted: the part itself plus room to unpack what it holds. */
const SPACE_MARGIN = 2 * 1024 ** 3

const ImportStatusSchema = z.object({
  id: z.string().uuid(),
  source: z.enum(['google', 'apple', 'generic']),
  status: z.enum(['uploading', 'ready', 'indexing', 'importing', 'done', 'failed', 'cancelled']),
  phase: z.string().nullable().openapi({ description: 'What the runner is doing right now, e.g. "Importing photos"' }),
  currentFile: z.string().nullable(),
  archives: z.array(z.object({ name: z.string(), size: z.number().int(), done: z.boolean() })),
  total: z.number().int().openapi({ description: 'Media files seen so far (grows while importing)' }),
  imported: z.number().int(),
  duplicates: z.number().int(),
  skipped: z.number().int(),
  failed: z.number().int(),
  bytesDone: z.number().int(),
  bytesTotal: z.number().int(),
  issues: z.number().int(),
  issuesTruncated: z.number().int(),
  error: z.string().nullable(),
  finished: z.boolean(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  createdAt: z.string(),
}).openapi('ImportStatus')

const ArchiveUploadSchema = z.object({
  uploadId: z.string().uuid().openapi({ description: 'Send pieces with PUT /uploads/{uploadId}?offset=' }),
  offset: z.number().int(),
  chunkSize: z.number().int(),
  pieceBytes: z.number().int(),
}).openapi('ImportArchiveUpload')

async function mine(c: Ctx, id: string): Promise<ImportSession> {
  const [s] = await db.select().from(schema.importSessions)
    .where(and(eq(schema.importSessions.id, id), eq(schema.importSessions.userId, currentUser(c).id))).limit(1)
  if (!s) notFound('Import')
  return s!
}

const archivesOf = (s: ImportSession) => (s.archives as ImportArchive[] | null) ?? []
const isRunning = (s: ImportSession) => s.status === 'indexing' || s.status === 'importing'
/** Parts can still be added until the import is started, whether or not any have arrived yet. */
const isCollecting = (s: ImportSession) => s.status === 'uploading' || s.status === 'ready'

/** The one folder the admin opened for server-side imports, with a subfolder per user. */
async function folderFor(userId: string) {
  const { import: imp } = await getSettings()
  if (!imp.folderEnabled) fail(403, 'FOLDER_IMPORT_DISABLED', 'Importing from a folder on the server is switched off. An administrator can turn it on in Settings.')
  const base = imp.folderPath.trim() || join(config.dataDir, 'import')
  const dir = userImportDir(base, userId)
  await mkdir(dir, { recursive: true }).catch(() => {})
  return dir
}

importRoutes.openapi(createRoute({
  method: 'get', path: '/imports', tags, security: secured, summary: 'Your imports, newest first',
  responses: { 200: json(z.array(ImportStatusSchema)), ...errors },
}), async (c) => {
  const list = await db.select().from(schema.importSessions)
    .where(eq(schema.importSessions.userId, currentUser(c).id)).orderBy(desc(schema.importSessions.createdAt)).limit(50)
  return c.json(list.map(snapshot), 200)
})

importRoutes.openapi(createRoute({
  method: 'post', path: '/imports', tags, security: secured, summary: 'Start an import session',
  request: { body: body(z.object({ source: z.enum(['google', 'apple', 'generic']) }).openapi('CreateImportRequest')) },
  responses: { 201: json(ImportStatusSchema, 'Created'), ...errors, 429: json(z.any(), 'Too many open imports') },
}), async (c) => {
  const user = currentUser(c)
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.importSessions)
    .where(and(eq(schema.importSessions.userId, user.id), sql`status in ('uploading','ready','indexing','importing')`))
  if (n >= MAX_OPEN_IMPORTS) fail(429, 'TOO_MANY_IMPORTS', 'You already have an import running. Finish or cancel it first.')
  const [s] = await db.insert(schema.importSessions).values({ userId: user.id, source: c.req.valid('json').source }).returning()
  return c.json(snapshot(s!), 201)
})

importRoutes.openapi(createRoute({
  method: 'get', path: '/imports/folder', tags, security: secured, summary: 'Archives and media waiting in your folder on the server',
  description: 'Only available when an administrator switched folder imports on. Symlinks and anything outside the folder are ignored.',
  responses: {
    200: json(z.object({
      path: z.string(), files: z.array(z.object({ relPath: z.string(), size: z.number().int(), kind: z.enum(['zip', 'tar', 'file']) })),
    }).openapi('ImportFolderListing')),
    ...errors,
  },
}), async (c) => {
  const dir = await folderFor(currentUser(c).id)
  const files = await listFolder(dir)
  return c.json({ path: dir, files: files.map((f) => ({ relPath: f.relPath, size: f.size, kind: f.kind })) }, 200)
})

importRoutes.openapi(createRoute({
  method: 'get', path: '/imports/{id}', tags, security: secured, summary: 'Full status of one import',
  request: { params: IdParam }, responses: { 200: json(ImportStatusSchema), ...errors },
}), async (c) => c.json(snapshot(await mine(c, c.req.valid('param').id)), 200))

importRoutes.openapi(createRoute({
  method: 'post', path: '/imports/{id}/archives', tags, security: secured,
  summary: 'Declare an archive part and get a resumable upload for it',
  description: 'Send the bytes with PUT /uploads/{uploadId}?offset=, exactly as for a big video, then call this import\'s finish endpoint.',
  request: { params: IdParam, body: body(z.object({ filename: z.string().min(1).max(500), size: z.number().int().positive() }).openapi('ImportArchiveRequest')) },
  responses: { 201: json(ArchiveUploadSchema, 'Upload started'), ...errors, 413: json(z.any(), 'Not enough free space') },
}), async (c) => {
  const user = currentUser(c)
  const s = await mine(c, c.req.valid('param').id)
  if (!isCollecting(s)) fail(409, 'IMPORT_STARTED', 'This import has already been started, so no more archives can be added.')
  if (archivesOf(s).length >= MAX_PARTS) fail(409, 'TOO_MANY_PARTS', `An import takes at most ${MAX_PARTS} archives.`)
  const b = c.req.valid('json')
  const filename = safeFilename(b.filename)
  const loc = await getDefaultLocation()
  const free = (await diskUsage(absPath(loc, '.')))?.freeBytes
  if (free != null && free < b.size + SPACE_MARGIN) {
    fail(413, 'NO_SPACE', `Not enough free space on the server for this archive (${Math.round(b.size / 1024 ** 3)} GB needed, ${Math.round(free / 1024 ** 3)} GB free). Import the parts in smaller batches.`)
  }
  const path = await newStagingPath(loc)
  await createStaging(path, b.size)
  const [u] = await db.insert(schema.uploadSessions).values({
    userId: user.id, filename, sizeBytes: b.size, storageLocationId: loc.id, stagingPath: path,
  }).returning()
  return c.json({ uploadId: u!.id, offset: 0, chunkSize: CHUNK_SIZE, pieceBytes: PIECE_BYTES }, 201)
})

importRoutes.openapi(createRoute({
  method: 'post', path: '/imports/{id}/archives/{uploadId}/finish', tags, security: secured, summary: 'An archive part is fully uploaded',
  request: { params: IdParam.extend({ uploadId: z.string().uuid().openapi({ param: { name: 'uploadId', in: 'path' } }) }) },
  responses: { 200: json(ImportStatusSchema), ...errors, 409: json(z.any(), 'Not all bytes received') },
}), async (c) => {
  const user = currentUser(c)
  const p = c.req.valid('param')
  const s = await mine(c, p.id)
  if (!isCollecting(s)) fail(409, 'IMPORT_STARTED', 'This import has already been started.')
  const [u] = await db.select().from(schema.uploadSessions)
    .where(and(eq(schema.uploadSessions.id, p.uploadId), eq(schema.uploadSessions.userId, user.id))).limit(1)
  if (!u) notFound('Upload')
  const offset = await stagingOffset(u!.stagingPath)
  if (offset !== u!.sizeBytes) fail(409, 'INCOMPLETE', `Only ${offset} of ${u!.sizeBytes} bytes received`, { offset })
  const kind = archiveKind(u!.filename) ?? 'file'
  const list = [...archivesOf(s), { name: u!.filename, size: u!.sizeBytes, path: u!.stagingPath, done: false, kind }]
  await db.delete(schema.uploadSessions).where(eq(schema.uploadSessions.id, u!.id))
  const [row] = await db.update(schema.importSessions)
    .set({ archives: list, status: 'ready', bytesTotal: list.reduce((n, a) => n + a.size, 0), updatedAt: new Date() })
    .where(eq(schema.importSessions.id, s.id)).returning()
  return c.json(snapshot(row!), 200)
})

importRoutes.openapi(createRoute({
  method: 'post', path: '/imports/{id}/folder', tags, security: secured, summary: 'Take archives from your folder on the server',
  request: { params: IdParam, body: body(z.object({ paths: z.array(z.string().min(1).max(500)).min(1).max(MAX_PARTS) }).openapi('ImportFolderRequest')) },
  responses: { 200: json(ImportStatusSchema), ...errors },
}), async (c) => {
  const s = await mine(c, c.req.valid('param').id)
  if (!isCollecting(s)) fail(409, 'IMPORT_STARTED', 'This import has already been started.')
  const dir = await folderFor(currentUser(c).id)
  // Only names the scan itself returned are accepted, so a path from the request never reaches the disk.
  const allowed = new Map((await listFolder(dir)).map((f) => [f.relPath, f]))
  const picked = c.req.valid('json').paths.map((p) => allowed.get(p) ?? fail(404, 'NOT_IN_FOLDER', `${p} is not in your import folder`))
  const list = [...archivesOf(s), ...picked.map((f) => ({ name: f.relPath.split('/').pop()!, size: f.size, path: f.path, done: false, kind: f.kind, plain: true }))]
  const [row] = await db.update(schema.importSessions)
    .set({ archives: list, status: 'ready', bytesTotal: list.reduce((n, a) => n + a.size, 0), updatedAt: new Date() })
    .where(eq(schema.importSessions.id, s.id)).returning()
  return c.json(snapshot(row!), 200)
})

importRoutes.openapi(createRoute({
  method: 'post', path: '/imports/{id}/start', tags, security: secured, summary: 'Index the archives and import what is in them',
  request: { params: IdParam }, responses: { 200: json(ImportStatusSchema), ...errors, 409: json(z.any(), 'Nothing to import') },
}), async (c) => {
  const s = await mine(c, c.req.valid('param').id)
  if (isRunning(s)) return c.json(snapshot(s), 200)
  if (s.status === 'done') fail(409, 'ALREADY_DONE', 'This import has already finished.')
  if (!archivesOf(s).length) fail(409, 'NO_ARCHIVES', 'Add at least one archive before starting the import.')
  if (archivesOf(s).some((x) => x.removed)) fail(409, 'PARTS_REMOVED', PARTS_REMOVED)
  const [row] = await db.update(schema.importSessions)
    .set({ status: 'indexing', phase: 'Queued', error: null, startedAt: s.startedAt ?? new Date(), finishedAt: null, updatedAt: new Date() })
    .where(eq(schema.importSessions.id, s.id)).returning()
  await enqueue('import.run', { importId: s.id }, { priority: -1, maxAttempts: 1 })
  return c.json(snapshot(row!), 200)
})

importRoutes.openapi(createRoute({
  method: 'post', path: '/imports/{id}/cancel', tags, security: secured, summary: 'Stop an import (what is already imported stays)',
  request: { params: IdParam }, responses: { 200: json(ImportStatusSchema), ...errors },
}), async (c) => {
  const s = await mine(c, c.req.valid('param').id)
  // A finished, failed or already cancelled import keeps its real outcome.
  if (s.status === 'done' || s.status === 'failed' || s.status === 'cancelled') return c.json(snapshot(s), 200)
  askCancel(s.id)
  const [row] = await db.update(schema.importSessions)
    .set({ status: 'cancelled', phase: 'Cancelled', currentFile: null, finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(schema.importSessions.id, s.id)).returning()
  importEvents.emit(s.id, row!)
  return c.json(snapshot(row!), 200)
})

importRoutes.openapi(createRoute({
  method: 'delete', path: '/imports/{id}', tags, security: secured, summary: 'Delete an import and its uploaded archives',
  request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors, 409: json(z.any(), 'Still running') },
}), async (c) => {
  const s = await mine(c, c.req.valid('param').id)
  if (isRunning(s)) fail(409, 'IMPORT_RUNNING', 'Cancel this import before deleting it.')
  await dropStagedArchives(s)
  await db.delete(schema.importSessions).where(eq(schema.importSessions.id, s.id))
  return c.json({ ok: true as const }, 200)
})

importRoutes.openapi(createRoute({
  method: 'get', path: '/imports/{id}/issues', tags, security: secured, summary: 'What could not be imported',
  request: { params: IdParam },
  responses: { 200: json(z.object({ issues: z.array(z.object({ file: z.string(), reason: z.string() })), truncated: z.number().int() }).openapi('ImportIssues')), ...errors },
}), async (c) => {
  const s = await mine(c, c.req.valid('param').id)
  return c.json({ issues: (s.issues as ImportIssue[] | null) ?? [], truncated: s.issuesTruncated }, 200)
})

importRoutes.openapi(createRoute({
  method: 'get', path: '/imports/{id}/report.csv', tags, security: secured, summary: 'The same report as a CSV file',
  request: { params: IdParam },
  responses: { 200: { description: 'CSV report', content: { 'text/csv': { schema: z.string() } } }, ...errors },
}), async (c) => {
  const s = await mine(c, c.req.valid('param').id)
  const issues = (s.issues as ImportIssue[] | null) ?? []
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`
  const csv = ['file,reason', ...issues.map((i) => `${esc(i.file)},${esc(i.reason)}`)].join('\r\n')
  return new Response(csv, {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="import-report-${s.id}.csv"`, 'cache-control': 'no-store' },
  })
})

/** Progress snapshots while the import runs. The session cookie travels with EventSource on same-origin. */
importRoutes.openapi(createRoute({
  method: 'get', path: '/imports/{id}/events', tags, security: secured, summary: 'Live progress (Server-Sent Events)',
  description: 'Sends an ImportStatus as "status" at most about four times a second, a comment every 15 s to keep the connection alive, and closes when the import finishes. Clients that cannot use SSE poll GET /imports/{id} instead.',
  request: { params: IdParam }, responses: { 200: { description: 'text/event-stream of ImportStatus' }, ...errors },
}), async (c) => {
  const s = await mine(c, c.req.valid('param').id)
  return streamSSE(c, async (stream) => {
    let last = ''
    const send = async (row: ImportSession) => {
      const snap = snapshot(row)
      const text = JSON.stringify(snap)
      if (text === last) return snap.finished
      last = text
      await stream.writeSSE({ event: 'status', data: text })
      return snap.finished
    }
    let closed = false
    const queue: ImportSession[] = []
    const onRow = (row: ImportSession) => { queue.push(row) }
    importEvents.on(s.id, onRow)
    stream.onAbort(() => { closed = true })
    try {
      if (await send(s)) return
      let beat = Date.now()
      // At most four snapshots a second: the runner writes far more often than a browser can paint.
      while (!closed) {
        const row = queue.pop()
        queue.length = 0
        if (row) {
          if (await send(row)) return
        } else if (Date.now() - beat > 15_000) {
          beat = Date.now()
          await stream.write(': ping\n\n')
          // A client that went away is only noticed when a write fails, so re-read in case the job died.
          const [fresh] = await db.select().from(schema.importSessions).where(eq(schema.importSessions.id, s.id)).limit(1)
          if (!fresh || (await send(fresh))) return
        }
        await stream.sleep(250)
      }
    } finally {
      importEvents.off(s.id, onRow)
    }
  })
})

/** What an import that lost its parts says about it (and what Start answers), so nobody waits for a resume that can't happen. */
export const PARTS_REMOVED = 'The uploaded parts were removed after 7 days without activity, to free the space. Start a new import and add them again.'

/**
 * Give back the disk space of imports left alone for `maxAgeMs` (7 days by default):
 * - never started ("uploading", or "ready" with every part in): the parts and the import go;
 * - stopped part-way ("failed" or "cancelled"): the parts not read yet go, and the import stays with its
 *   summary and report, marked so it can't be started again.
 * Parts read from the server import folder belong to the admin and are never touched.
 */
export async function cleanupImports(maxAgeMs = 7 * 24 * 3600_000) {
  const older = sql`coalesce(finished_at, updated_at) < now() - interval '1 millisecond' * ${maxAgeMs}`
  const unstarted = await db.select().from(schema.importSessions).where(sql`status in ('uploading', 'ready') and ${older}`)
  for (const s of unstarted) {
    await dropStagedArchives(s)
    await db.delete(schema.importSessions).where(eq(schema.importSessions.id, s.id))
  }
  let stopped = 0
  for (const s of await db.select().from(schema.importSessions).where(sql`status in ('failed', 'cancelled') and ${older}`)) {
    const list = archivesOf(s)
    const left = list.filter((a) => !a.plain && !a.done && !a.removed)
    if (!left.length) continue
    for (const a of left) await rm(a.path, { force: true }).catch(() => {})
    const archives = list.map((a) => (left.includes(a) ? { ...a, removed: true } : a))
    const error = s.error ? `${s.error}\n\n${PARTS_REMOVED}` : PARTS_REMOVED
    // updated_at is left alone on purpose: this is housekeeping, not something the person did.
    await db.update(schema.importSessions).set({ archives, error: error.slice(0, 4000) }).where(eq(schema.importSessions.id, s.id))
    stopped++
  }
  return { deleted: unstarted.length, freed: stopped }
}
