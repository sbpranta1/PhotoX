/**
 * The last step of every upload, shared by the one-shot upload (POST /assets) and the resumable one
 * (/uploads). By the time a file gets here it is already encrypted in the location's .tmp folder.
 *
 * Checks, in order: the content really is a photo or video (by its bytes, not its name), it is not already
 * in the library, the virus scanner is happy, the quota allows it. Only then is it moved into the library.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset, StorageLocation, User } from '../db/schema'
import { enqueue } from '../jobs/queue'
import { readImageMeta, readVideoMeta, wallClock, type MediaMeta } from '../media/metadata'
import { pairLivePhoto } from '../media/live'
import { demuxerFor, detectMedia } from '../media/mime'
import { sniff } from '../media/sniff'
import { audit } from './audit'
import { clamTarget, scanStream } from './clamav'
import type { Ctx } from './context'
import { readEncryptedHead } from './cryptfile'
import { autoSaveToPartner, cloneAsset, findStoredCopy } from './duo'
import { ApiError, fail } from './errors'
import { withPlainUrl } from './plainserve'
import { getSettings } from './settings'
import { absPath, getLocation } from './storage'
import { openStored, storedSize } from './stored'

export type UploadOutcome = { code: 200 | 201; body: { id: string; duplicate: boolean; status: Asset['status'] } }

/** A finished, encrypted upload waiting in `<location>/.tmp`. */
export type Staged = { loc: StorageLocation; path: string; size: number; sha1: string; head: Buffer }
export type UploadInfo = { filename: string; tzOffset: number; modifiedMs?: number | null }

/** Private staging folder of a storage location (same disk as the library, so the final move is a rename). */
export async function stagingDir(loc: StorageLocation) {
  const d = absPath(loc, '.tmp')
  await mkdir(d, { recursive: true, mode: 0o700 })
  return d
}
export const newStagingPath = async (loc: StorageLocation) => join(await stagingDir(loc), randomUUID())

export async function usedBytes(userId: string) {
  const [r] = await db.select({ b: sql<number>`coalesce(sum(size_bytes),0)::float8` }).from(schema.assets).where(eq(schema.assets.ownerId, userId))
  return r.b
}

export async function checkQuota(user: User, extra: number) {
  if (user.quotaBytes != null && (await usedBytes(user.id)) + extra > user.quotaBytes) fail(413, 'QUOTA_EXCEEDED', 'Storage quota exceeded')
}

/** Decide the stored type from the content. The name only has to agree on photo vs video. */
export function classify(head: Uint8Array, filename: string) {
  const real = sniff(head, filename)
  if (!real) fail(415, 'UNSUPPORTED_CONTENT', `${filename} is not a photo or video PhotoX can read (its content does not match any supported format)`)
  const named = detectMedia(filename)
  if (named && named.type !== real!.type) fail(415, 'CONTENT_MISMATCH', `${filename} is named like a ${named.type} but its content is a ${real!.label} ${real!.type}`)
  return real!
}

/** Scan with ClamAV according to the admin setting. Throws (and audits) when the file must be refused. */
export async function virusCheck(c: Ctx | null, userId: string, path: string, filename: string) {
  const sec = (await getSettings()).security
  if (sec.virusScan === 'off') return { scanned: false as const }
  const enforce = sec.virusScan === 'enforce'
  const target = clamTarget()
  if (!target) {
    if (enforce) fail(503, 'SCANNER_UNAVAILABLE', 'Virus scanning is required but no ClamAV scanner is configured on the server')
    console.warn('[upload] virus scan is on but CLAMAV_HOST is not set; file accepted unscanned')
    return { scanned: false as const }
  }
  const f = await openStored(path)
  let r
  try { r = await scanStream(target, f.stream(), sec.scanMaxMB * 1024 * 1024) } finally { await f.close() }
  if (r.status === 'infected') {
    await audit(c, 'upload.virus_found', { userId, details: { filename, signature: r.signature } })
    fail(422, 'VIRUS_FOUND', `The virus scanner rejected ${filename} (${r.signature}). It was not stored.`)
  }
  if (r.status === 'error') {
    await audit(c, 'upload.scan_failed', { userId, details: { filename, error: r.error } })
    if (enforce) fail(503, 'SCAN_FAILED', 'The virus scanner could not check this file right now. Try again in a minute.')
    console.warn(`[upload] scan failed, accepted anyway (mode warn): ${r.error}`)
    return { scanned: false as const }
  }
  if (r.partial) {
    // ClamAV cannot take more than about 2 GB per stream, so the rest of a long video is not scanned.
    // Not refused even in enforce mode: content sniffing already proved it is a photo or video, and
    // PhotoX never runs uploaded files. Recorded so an admin can see which files were only partly checked.
    await audit(c, 'upload.scan_partial', { userId, details: { filename, scannedMB: Math.round(r.scannedBytes / 1024 / 1024) } })
  }
  return { scanned: true as const, partial: r.partial }
}

const EXIF_BYTES = 64 * 1024 * 1024

async function readMeta(path: string, size: number, type: 'image' | 'video', mime: string, tzOffset: number): Promise<MediaMeta> {
  if (type === 'image') return readImageMeta(await readEncryptedHead(path, Math.min(size, EXIF_BYTES)))
  return withPlainUrl(path, (url) => readVideoMeta(url, tzOffset, demuxerFor(mime)), 10 * 60_000)
}

/**
 * Turn a staged upload into a library item. The staged file is consumed (moved or deleted), except that with
 * `keepIfRetryable` a temporary failure (503, e.g. the scanner is down) leaves it so the client can retry
 * the finish step without sending gigabytes again.
 */
export async function ingestStaged(c: Ctx | null, user: User, f: Staged, info: UploadInfo, opts: { keepIfRetryable?: boolean } = {}): Promise<UploadOutcome> {
  let moved = false
  let keep = false
  try {
    if (f.size === 0) fail(400, 'EMPTY_BODY', 'No file data received')
    const media = classify(f.head, info.filename)
    const checksum = f.sha1

    const dupe = async () => {
      const [d] = await db.select().from(schema.assets).where(and(eq(schema.assets.ownerId, user.id), eq(schema.assets.checksum, checksum))).limit(1)
      if (!d) return null
      if (d.deletedAt) await db.update(schema.assets).set({ deletedAt: null, updatedAt: new Date() }).where(eq(schema.assets.id, d.id))
      return d
    }
    const existing = await dupe()
    if (existing) return { code: 200, body: { id: existing.id, duplicate: true, status: existing.status } }

    // Someone on this server (a Duo partner, a family member) already stored this exact file: keep one copy.
    // Safe to share because the uploader just proved they have the same bytes.
    const stored = await findStoredCopy(checksum, async (s) => (await storedSize(absPath(await getLocation(s.storageLocationId), s.originalPath))) === f.size)
    if (stored) {
      const { asset, created } = await cloneAsset(stored, user.id, { filename: info.filename })
      if (!created) return { code: 200, body: { id: asset.id, duplicate: true, status: asset.status } }
      await pairLivePhoto(asset.id)
      await autoSaveToPartner(asset.id)
      return { code: 201, body: { id: asset.id, duplicate: false, status: asset.status } }
    }

    await checkQuota(user, f.size)
    await virusCheck(c, user.id, f.path, info.filename)

    const meta = await readMeta(f.path, f.size, media.type, media.mime, info.tzOffset)
    const modified = Number(info.modifiedMs)
    const takenAt = meta.takenAt
      ?? (Number.isFinite(modified) && modified > 0 ? wallClock(new Date(modified), info.tzOffset) : wallClock(new Date(), info.tzOffset))

    // Stored names carry no file name or extension: the disk reveals nothing about what a file is.
    const [yyyy, mm] = takenAt.split(/[- ]/)
    const dir = `originals/${user.id}/${yyyy}/${mm}`
    await mkdir(absPath(f.loc, dir), { recursive: true })
    const rel = `${dir}/${randomUUID()}`
    await rename(f.path, absPath(f.loc, rel))
    moved = true

    try {
      const [a] = await db.insert(schema.assets).values({
        ownerId: user.id, type: media.type, mimeType: media.mime, originalFilename: info.filename, sizeBytes: f.size, checksum,
        storageLocationId: f.loc.id, originalPath: rel, takenAt, tzOffsetMin: meta.tzOffsetMin ?? (meta.takenAt ? null : info.tzOffset),
        width: meta.width, height: meta.height, durationMs: meta.durationMs, latitude: meta.latitude, longitude: meta.longitude,
        cameraMake: meta.cameraMake, cameraModel: meta.cameraModel, lensModel: meta.lensModel, fNumber: meta.fNumber,
        exposureTime: meta.exposureTime, iso: meta.iso, focalLength: meta.focalLength, exif: meta.exif,
        livePhotoCid: meta.contentId,
      }).returning()
      // Either half of a Live Photo can arrive first, so both look for their partner.
      await pairLivePhoto(a.id)
      await enqueue('asset.process', { assetId: a.id }, { priority: 10 })
      return { code: 201, body: { id: a.id, duplicate: false, status: a.status } }
    } catch (e) {
      // Concurrent upload of the same file: unique (owner, checksum) wins.
      await rm(absPath(f.loc, rel), { force: true })
      const d = await dupe()
      if (d) return { code: 200, body: { id: d.id, duplicate: true, status: d.status } }
      throw e
    }
  } catch (e) {
    if (opts.keepIfRetryable && isRetryable(e)) keep = true
    throw e
  } finally {
    if (!moved && !keep) await rm(f.path, { force: true })
  }
}

export const isRetryable = (e: unknown) => e instanceof ApiError && e.status === 503
