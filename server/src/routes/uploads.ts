/**
 * Resumable uploads for big files (videos over 5 GB, huge panoramas). Cloudflare's free plan refuses request
 * bodies over 100 MB, so large files are sent in pieces:
 *
 *   POST /uploads              declare name and size      -> { id, offset: 0, pieceBytes }
 *   PUT  /uploads/{id}?offset= send the next piece          -> { offset }
 *   GET  /uploads/{id}         where did we get to? (resume after a dropped connection)
 *   POST /uploads/{id}/finish  checks + store              -> same result as POST /assets
 *
 * Every piece is encrypted as it arrives, so even a half-finished upload is never on disk in plain form.
 */
import { createRoute, z } from '@hono/zod-openapi'
import { and, eq, sql } from 'drizzle-orm'
import { rm } from 'node:fs/promises'
import { config } from '../config'
import { db, schema } from '../db'
import type { UploadSession } from '../db/schema'
import { currentUser, requireUser } from '../lib/auth'
import type { Ctx } from '../lib/context'
import { appendStaging, CHUNK_SIZE, createStaging, CryptFileError, stagingOffset } from '../lib/cryptfile'
import { fail, notFound } from '../lib/errors'
import { safeFilename } from '../lib/files'
import { checkQuota, ingestStaged, isRetryable, newStagingPath } from '../lib/ingest'
import { router } from '../lib/router'
import { getDefaultLocation, getLocation } from '../lib/storage'
import { openStored } from '../lib/stored'
import { detectMedia } from '../media/mime'
import { SNIFF_BYTES } from '../media/sniff'
import { body, errors, IdParam, json, OkSchema, secured } from './schemas'

export const uploadRoutes = router()
uploadRoutes.use('/uploads', requireUser)
uploadRoutes.use('/uploads/*', requireUser)
const tags = ['Uploads']

/**
 * Pieces must be a whole number of encryption chunks (except the last). 64 MiB means half as many round trips
 * as before and still stays under Cloudflare's 100 MB request cap. A piece cut off half way is kept up to its
 * last whole chunk, so a dropped connection costs at most one chunk.
 */
export const PIECE_BYTES = 64 * CHUNK_SIZE
const MAX_PIECE = 96 * CHUNK_SIZE
const MAX_OPEN_SESSIONS = 50

/**
 * SHA-1 and first bytes of each upload, worked out while the pieces arrive, so finishing does not have to
 * read and decrypt the whole file again. Only valid while it covers exactly the bytes on disk; after a server
 * restart or anything unusual it is dropped and finish falls back to reading the file.
 */
type Running = { hasher: Bun.CryptoHasher; offset: number; head: Buffer[]; headLen: number; touched: number }
const running = new Map<string, Running>()
const RUNNING_TTL = 24 * 3600_000

function track(id: string, offset: number): Running | null {
  const now = Date.now()
  for (const [k, r] of running) if (now - r.touched > RUNNING_TTL) running.delete(k)
  let r = running.get(id) ?? null
  if (offset === 0) { r = { hasher: new Bun.CryptoHasher('sha1'), offset: 0, head: [], headLen: 0, touched: now }; running.set(id, r) }
  if (!r || r.offset !== offset) { running.delete(id); return null }
  r.touched = now
  return r
}

function feed(r: Running, plain: Uint8Array) {
  r.hasher.update(plain)
  if (r.headLen < SNIFF_BYTES) { const t = plain.subarray(0, SNIFF_BYTES - r.headLen); r.head.push(Buffer.from(t)); r.headLen += t.byteLength }
  r.offset += plain.byteLength
}

// One request at a time per upload, so two tabs can't interleave pieces.
const busy = new Set<string>()
async function exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
  if (busy.has(id)) fail(409, 'UPLOAD_BUSY', 'Another request is already writing to this upload')
  busy.add(id)
  try { return await fn() } finally { busy.delete(id) }
}

const UploadState = z.object({
  id: z.string().uuid(),
  filename: z.string(),
  size: z.number().openapi({ description: 'Declared total size in bytes' }),
  offset: z.number().openapi({ description: 'Bytes safely stored so far. Send the next piece from here.' }),
  chunkSize: z.number().openapi({ description: 'Pieces must start at a multiple of this' }),
  pieceBytes: z.number().openapi({ description: 'Recommended piece size' }),
  complete: z.boolean(),
}).openapi('UploadState')

const toState = (s: UploadSession, offset: number) => ({
  id: s.id, filename: s.filename, size: s.sizeBytes, offset, chunkSize: CHUNK_SIZE, pieceBytes: PIECE_BYTES, complete: offset === s.sizeBytes,
})

async function mySession(c: Ctx, id: string): Promise<UploadSession> {
  const [s] = await db.select().from(schema.uploadSessions).where(and(eq(schema.uploadSessions.id, id), eq(schema.uploadSessions.userId, currentUser(c).id))).limit(1)
  if (!s) notFound('Upload')
  return s!
}

async function offsetOf(s: UploadSession) {
  try { return await stagingOffset(s.stagingPath) } catch {
    await db.delete(schema.uploadSessions).where(eq(schema.uploadSessions.id, s.id))
    return fail(410, 'UPLOAD_GONE', 'This upload expired or its data is gone. Start it again.')
  }
}

uploadRoutes.openapi(createRoute({
  method: 'post', path: '/uploads', tags, security: secured, summary: 'Start a resumable upload',
  request: { body: body(z.object({
    filename: z.string().min(1).max(500),
    size: z.number().int().positive(),
    modifiedMs: z.number().int().optional().openapi({ description: 'File last-modified time, ms since epoch' }),
    tzOffsetMin: z.number().int().min(-900).max(900).optional().openapi({ description: 'Client UTC offset in minutes east of UTC' }),
  }).openapi('StartUploadRequest')) },
  responses: { 201: json(UploadState, 'Started'), ...errors, 413: json(z.any(), 'Too large / over quota') },
}), async (c) => {
  const user = currentUser(c)
  const b = c.req.valid('json')
  const filename = safeFilename(b.filename)
  if (!detectMedia(filename)) fail(415, 'UNSUPPORTED_TYPE', `Unsupported file type: ${filename}`)
  if (b.size > config.maxUploadBytes) fail(413, 'TOO_LARGE', 'File is too large')
  await checkQuota(user, b.size)
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.uploadSessions).where(eq(schema.uploadSessions.userId, user.id))
  if (n >= MAX_OPEN_SESSIONS) fail(429, 'TOO_MANY_UPLOADS', 'Too many unfinished uploads. Finish or cancel some first.')
  const loc = await getDefaultLocation()
  const path = await newStagingPath(loc)
  await createStaging(path, b.size)
  const [s] = await db.insert(schema.uploadSessions).values({
    userId: user.id, filename, sizeBytes: b.size, modifiedMs: b.modifiedMs ?? null,
    tzOffsetMin: b.tzOffsetMin ?? null, storageLocationId: loc.id, stagingPath: path,
  }).returning()
  return c.json(toState(s, 0), 201)
})

uploadRoutes.openapi(createRoute({
  method: 'get', path: '/uploads/{id}', tags, security: secured, summary: 'Progress of an upload (use the offset to resume)',
  request: { params: IdParam }, responses: { 200: json(UploadState), ...errors },
}), async (c) => {
  const s = await mySession(c, c.req.valid('param').id)
  // offsetOf may trim a torn chunk, so it must never run while a PUT is still writing.
  return exclusive(s.id, async () => c.json(toState(s, await offsetOf(s)), 200))
})

uploadRoutes.openapi(createRoute({
  method: 'put', path: '/uploads/{id}', tags, security: secured, summary: 'Send the next piece (raw bytes)',
  description: 'offset must equal the current offset. A piece that is cut off is kept up to the last whole chunk; the response says where to continue.',
  request: {
    params: IdParam,
    query: z.object({ offset: z.coerce.number().int().min(0) }),
    body: { required: true, content: { 'application/octet-stream': { schema: z.string().openapi({ type: 'string', format: 'binary' }) } } },
  },
  responses: { 200: json(UploadState), ...errors, 409: json(z.any(), 'Wrong offset') },
}), async (c) => {
  const s = await mySession(c, c.req.valid('param').id)
  const offset = c.req.valid('query').offset
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > MAX_PIECE) fail(413, 'PIECE_TOO_LARGE', `Pieces can be at most ${MAX_PIECE} bytes`)
  const stream = c.req.raw.body
  if (!stream) fail(400, 'EMPTY_BODY', 'No data received')
  return exclusive(s.id, async () => {
    const current = await offsetOf(s)
    if (offset !== current) fail(409, 'OFFSET_MISMATCH', `Continue from byte ${current}`, { offset: current })
    let got = 0
    let next: number
    const r = track(s.id, offset)
    try {
      next = await appendStaging(s.stagingPath, offset, stream!, (n) => { got += n; if (got > MAX_PIECE) throw new CryptFileError('Piece is too large') }, r ? (p) => feed(r, p) : undefined)
    } catch (e) {
      if (e instanceof CryptFileError) fail(400, 'BAD_PIECE', e.message)
      throw e
    }
    if (r && r.offset !== next) running.delete(s.id)
    await db.update(schema.uploadSessions).set({ updatedAt: new Date() }).where(eq(schema.uploadSessions.id, s.id))
    return c.json(toState(s, next), 200)
  })
})

uploadRoutes.openapi(createRoute({
  method: 'post', path: '/uploads/{id}/finish', tags, security: secured, summary: 'All pieces sent: check the file and add it to the library',
  description: 'Same checks and result as POST /assets. A 503 (virus scanner unavailable) keeps the upload so finish can be retried.',
  request: { params: IdParam },
  responses: { 201: json(z.any(), 'Stored (UploadResult)'), 200: json(z.any(), 'Duplicate (UploadResult)'), ...errors, 409: json(z.any(), 'Not all bytes received') },
}), async (c) => {
  const user = currentUser(c)
  const s = await mySession(c, c.req.valid('param').id)
  return exclusive(s.id, async () => {
    const offset = await offsetOf(s)
    if (offset !== s.sizeBytes) fail(409, 'INCOMPLETE', `Only ${offset} of ${s.sizeBytes} bytes received`, { offset })
    let sha1: string, head: Buffer
    const r = running.get(s.id)
    running.delete(s.id)
    if (r && r.offset === s.sizeBytes) {
      // Hashed while the pieces arrived: no need to read gigabytes back.
      sha1 = r.hasher.digest('hex')
      head = Buffer.concat(r.head)
    } else {
      // Read it all back once: proves every piece decrypts and gives the checksum and the first bytes.
      const f = await openStored(s.stagingPath)
      const hasher = new Bun.CryptoHasher('sha1')
      const parts: Buffer[] = []
      let headLen = 0
      try {
        for await (const chunk of f.stream() as unknown as AsyncIterable<Uint8Array>) {
          hasher.update(chunk)
          if (headLen < SNIFF_BYTES) { const t = chunk.subarray(0, SNIFF_BYTES - headLen); parts.push(Buffer.from(t)); headLen += t.byteLength }
        }
      } finally {
        await f.close()
      }
      sha1 = hasher.digest('hex')
      head = Buffer.concat(parts)
    }
    const loc = await getLocation(s.storageLocationId)
    const done = async () => { await db.delete(schema.uploadSessions).where(eq(schema.uploadSessions.id, s.id)) }
    try {
      const out = await ingestStaged(c, user, { loc, path: s.stagingPath, size: s.sizeBytes, sha1, head }, {
        filename: s.filename, tzOffset: s.tzOffsetMin ?? -new Date().getTimezoneOffset(), modifiedMs: s.modifiedMs,
      }, { keepIfRetryable: true })
      await done()
      return c.json(out.body, out.code)
    } catch (e) {
      if (!isRetryable(e)) await done()
      throw e
    }
  })
})

uploadRoutes.openapi(createRoute({
  method: 'delete', path: '/uploads/{id}', tags, security: secured, summary: 'Cancel an upload',
  request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const s = await mySession(c, c.req.valid('param').id)
  return exclusive(s.id, async () => {
    running.delete(s.id)
    await db.delete(schema.uploadSessions).where(eq(schema.uploadSessions.id, s.id))
    await rm(s.stagingPath, { force: true })
    return c.json({ ok: true as const }, 200)
  })
})
