/**
 * Live Photos: an iPhone sends the two halves as two separate uploads, a still (HEIC/JPEG) and a short
 * QuickTime video. This module ties them together so the library shows one item (the still) that can play
 * its motion half, and keeps the pair in step when the still is trashed, locked, archived or copied.
 *
 * The still carries `livePhotoVideoId`; the video is flagged `isLiveMotion` and is hidden from every
 * listing (lib/access.ts), though it can still be opened by id to play it.
 */
import { and, eq, inArray, isNull, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'

/** How far apart the two halves may have been taken for the file-name fallback. */
export const MAX_SKEW_MS = 3000
/** The motion half of a Live Photo is a couple of seconds long. */
export const MAX_MOTION_MS = 6000
/** Without a duration (ffprobe missing), only a small file can be a motion half. */
export const MAX_MOTION_BYTES = 15 * 1024 * 1024

const STILL_MIME = /^image\/(heic|heif|jpeg)$/
const MOTION_MIME = /^video\/(quicktime|mp4)$/

/** What pairing looks at; both database rows and test fixtures fit. */
export type Half = {
  type: Asset['type']; mimeType: string; originalFilename: string; takenAt: string
  durationMs?: number | null; sizeBytes?: number | null
}

/** File name without its extension, for matching IMG_1234.HEIC with IMG_1234.MOV (or .MP4 from Takeout). */
export const stem = (filename: string) => filename.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim().toLowerCase()

export const isStillHalf = (a: Half) => a.type === 'image' && STILL_MIME.test(a.mimeType)

export function isMotionHalf(a: Half): boolean {
  if (a.type !== 'video' || !MOTION_MIME.test(a.mimeType)) return false
  if (a.durationMs != null) return a.durationMs > 0 && a.durationMs <= MAX_MOTION_MS
  return Number(a.sizeBytes ?? Infinity) < MAX_MOTION_BYTES
}

/** Local wall-clock "YYYY-MM-DD HH:MM:SS" as milliseconds (the zone cancels out: both halves use the same). */
const clockMs = (takenAt: string) => Date.parse(`${takenAt.replace(' ', 'T').slice(0, 19)}Z`)

/** Time zones are whole quarter hours, at most 14 hours from UTC. */
const QUARTER_HOUR_MS = 15 * 60_000
const MAX_ZONE_MS = 14 * 3600_000

/**
 * True when two wall-clock times are the same moment: within a few seconds, or a whole number of quarter
 * hours apart (one half was dated in UTC or another zone, as a Takeout file without EXIF can be).
 */
export function sameMoment(t1: string, t2: string): boolean {
  const [s, v] = [clockMs(t1), clockMs(t2)]
  if (!Number.isFinite(s) || !Number.isFinite(v)) return false
  const d = Math.abs(s - v)
  if (d <= MAX_SKEW_MS) return true
  if (d > MAX_ZONE_MS + MAX_SKEW_MS) return false
  const off = d % QUARTER_HOUR_MS
  return Math.min(off, QUARTER_HOUR_MS - off) <= MAX_SKEW_MS
}

/** The fallback match when neither half has an Apple content identifier: same name, taken together. */
export function namesAndTimeMatch(still: Half, video: Half): boolean {
  if (stem(still.originalFilename) !== stem(video.originalFilename)) return false
  return sameMoment(still.takenAt, video.takenAt)
}

/** SQL: this row's file name has the same stem as `filename` (IMG_1234.HEIC and IMG_1234.MP4). */
export const sameStem = (col: SQL | AnyColumn, filename: string) =>
  sql`lower(trim(regexp_replace(regexp_replace(${col}, ${'^.*[\\\\/]'}, ''), ${'\\.[^.]+$'}, ''))) = ${stem(filename)}`

/** True when these two rows are the two halves of one Live Photo. */
export function isLivePair(still: Half & { livePhotoCid?: string | null }, video: Half & { livePhotoCid?: string | null }): boolean {
  if (!isStillHalf(still) || !isMotionHalf(video)) return false
  if (still.livePhotoCid && video.livePhotoCid) return still.livePhotoCid === video.livePhotoCid
  return namesAndTimeMatch(still, video)
}

const a = schema.assets
/** Rows nothing points at yet, so a video is never claimed by a second still. */
const unclaimed = sql`not exists (select 1 from assets s where s.live_photo_video_id = ${a.id})`

/** Order: same identifier, then same name, then anything taken at the same time (so the limit never hides the real half). */
export const matchFirst = (byCid: SQL | undefined, byName: SQL | undefined) =>
  sql`case when ${byCid ?? sql`false`} then 0 when ${byName ?? sql`false`} then 1 else 2 end`

/** Candidates on the other side of the pair: same owner, not trashed, not already part of a pair. */
async function candidates(row: Asset, want: 'still' | 'video'): Promise<Asset[]> {
  const sameClock = sql`abs(extract(epoch from (${a.takenAt} - ${row.takenAt}::timestamp))) * 1000 <= ${MAX_SKEW_MS}`
  const byCid = row.livePhotoCid ? and(eq(a.livePhotoCid, row.livePhotoCid), ne(a.id, row.id)) : undefined
  // Same name within a day either way: isLivePair then decides (identifier, or same moment in any zone).
  const byName = and(sameStem(a.originalFilename, row.originalFilename),
    sql`abs(extract(epoch from (${a.takenAt} - ${row.takenAt}::timestamp))) <= 15 * 3600`)
  return db.select().from(a).where(and(
    eq(a.ownerId, row.ownerId), isNull(a.deletedAt), ne(a.id, row.id),
    want === 'still' ? and(eq(a.type, 'image'), isNull(a.livePhotoVideoId)) : and(eq(a.type, 'video'), eq(a.isLiveMotion, false), unclaimed),
    or(byCid, sameClock, byName),
  )).orderBy(matchFirst(byCid, byName), a.createdAt).limit(20)
}

/**
 * Tie `still` to `video`. The motion half inherits where the still lives (trash, Locked folder, archive)
 * and stops being an item of its own. Returns false if another still got there first.
 */
export async function linkHalves(still: Asset, video: Asset): Promise<boolean> {
  const now = new Date()
  const cid = still.livePhotoCid ?? video.livePhotoCid ?? null
  const claimed = await db.update(a)
    .set({ isLiveMotion: true, livePhotoCid: cid, isArchived: still.isArchived, isLocked: still.isLocked, deletedAt: still.deletedAt, updatedAt: now })
    .where(and(eq(a.id, video.id), eq(a.isLiveMotion, false), unclaimed)).returning({ id: a.id })
  if (!claimed.length) return false
  const linked = await db.update(a).set({ livePhotoVideoId: video.id, livePhotoCid: cid, updatedAt: now })
    .where(and(eq(a.id, still.id), isNull(a.livePhotoVideoId))).returning({ id: a.id })
  if (!linked.length) {
    await db.update(a).set({ isLiveMotion: false, updatedAt: now }).where(eq(a.id, video.id))
    return false
  }
  // The motion half is never browsed on its own, so it leaves albums and links the upload may have put it in.
  await db.delete(schema.albumAssets).where(eq(schema.albumAssets.assetId, video.id))
  await db.delete(schema.sharedLinkAssets).where(eq(schema.sharedLinkAssets.assetId, video.id))
  await db.update(schema.albums).set({ coverAssetId: null }).where(eq(schema.albums.coverAssetId, video.id))
  return true
}

/**
 * Pair a freshly ingested (or re-read) asset with its other half, whichever arrived first.
 * Returns the id of the still of the pair, or null when this asset is not half of a Live Photo.
 */
export async function pairLivePhoto(assetId: string): Promise<string | null> {
  const [row] = await db.select().from(a).where(eq(a.id, assetId)).limit(1)
  if (!row || row.deletedAt) return null
  try {
    if (isStillHalf(row) && !row.livePhotoVideoId) {
      for (const v of await candidates(row, 'video')) {
        if (isLivePair(row, v) && (await linkHalves(row, v))) return row.id
      }
      return null
    }
    if (isMotionHalf(row) && !row.isLiveMotion) {
      for (const s of await candidates(row, 'still')) {
        if (isLivePair(s, row) && (await linkHalves(s, row))) return s.id
      }
    }
  } catch (e: any) {
    // Pairing is a convenience: never fail an upload over it.
    console.warn(`[live] pairing ${assetId} failed: ${e?.message ?? e}`)
  }
  return null
}

/** The motion halves of these stills (ignores ids that are not stills of a pair). */
export async function motionIdsOf(stillIds: string[]): Promise<string[]> {
  if (!stillIds.length) return []
  const r = await db.select({ id: a.livePhotoVideoId }).from(a)
    .where(and(inArray(a.id, stillIds), sql`${a.livePhotoVideoId} is not null`))
  return r.map((x) => x.id!).filter(Boolean)
}

/** These ids plus the motion half of every still among them (permanent delete takes the pair). */
export async function withMotionHalves(ids: string[]): Promise<string[]> {
  return [...new Set([...ids, ...(await motionIdsOf(ids))])]
}

/** Apply a state change (trash, restore, archive, lock) to the motion halves of these stills. */
export async function cascadeToMotion(stillIds: string[], set: Partial<Asset>): Promise<number> {
  const ids = await motionIdsOf(stillIds)
  if (!ids.length) return 0
  const r = await db.update(a).set({ ...set, updatedAt: new Date() }).where(inArray(a.id, ids)).returning({ id: a.id })
  return r.length
}
