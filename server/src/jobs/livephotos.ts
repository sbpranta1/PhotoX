/**
 * One-off pass over a library uploaded before PhotoX knew about Live Photos: read the Apple content
 * identifier of short videos and the stills taken next to them, and pair the halves (media/live.ts).
 * Runs once per server (recorded in the vault marker) and can be re-run from the admin page.
 */
import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'
import { readEncryptedHead } from '../lib/cryptfile'
import { readMarker, writeMarker } from '../lib/marker'
import { withPlainUrl } from '../lib/plainserve'
import { absPath, getLocation } from '../lib/storage'
import { isLivePair, linkHalves, matchFirst, MAX_MOTION_BYTES, MAX_MOTION_MS, MAX_SKEW_MS, sameStem } from '../media/live'
import { readImageMeta, readVideoMeta } from '../media/metadata'
import { demuxerFor } from '../media/mime'

/** Enough of a photo to hold its EXIF, including the Apple maker note. */
const HEAD_BYTES = 4 * 1024 * 1024
const a = schema.assets

/** Short videos that are not part of a pair yet: the ones worth probing. */
const motionCandidates = (afterId: string) => db.select().from(a).where(and(
  gt(a.id, afterId), eq(a.type, 'video'), eq(a.isLiveMotion, false), isNull(a.deletedAt),
  sql`${a.mimeType} in ('video/quicktime', 'video/mp4')`,
  or(sql`${a.durationMs} <= ${MAX_MOTION_MS}`, and(isNull(a.durationMs), sql`${a.sizeBytes} < ${MAX_MOTION_BYTES}`)),
  sql`not exists (select 1 from assets s where s.live_photo_video_id = ${a.id})`,
)).orderBy(asc(a.id)).limit(50)

/** Stills that could be the other half of `video`: same owner, unpaired, taken at the same moment. */
function stillCandidates(video: Asset) {
  const byCid = video.livePhotoCid ? eq(a.livePhotoCid, video.livePhotoCid) : undefined
  const byName = and(sameStem(a.originalFilename, video.originalFilename), sql`abs(extract(epoch from (${a.takenAt} - ${video.takenAt}::timestamp))) <= 15 * 3600`)
  return db.select().from(a).where(and(
    eq(a.ownerId, video.ownerId), eq(a.type, 'image'), isNull(a.deletedAt), isNull(a.livePhotoVideoId),
    sql`${a.mimeType} in ('image/heic', 'image/heif', 'image/jpeg')`,
    or(byCid, sql`abs(extract(epoch from (${a.takenAt} - ${video.takenAt}::timestamp))) * 1000 <= ${MAX_SKEW_MS}`, byName),
  )).orderBy(matchFirst(byCid, byName), asc(a.takenAt)).limit(20)
}

/** Read (and remember) the content identifier of a row whose metadata was never looked at for one. */
async function readContentId(row: Asset): Promise<Asset> {
  if (row.livePhotoCid) return row
  try {
    const path = absPath(await getLocation(row.storageLocationId), row.originalPath)
    const cid = row.type === 'image'
      ? (await readImageMeta(await readEncryptedHead(path, Math.min(Number(row.sizeBytes), HEAD_BYTES)))).contentId
      : (await withPlainUrl(path, (url) => readVideoMeta(url, row.tzOffsetMin ?? 0, demuxerFor(row.mimeType)), 60_000)).contentId
    if (!cid) return row
    await db.update(a).set({ livePhotoCid: cid }).where(eq(a.id, row.id))
    return { ...row, livePhotoCid: cid }
  } catch (e: any) {
    console.warn(`[live] could not read the content id of ${row.id}: ${e?.message ?? e}`)
    return row
  }
}

export type BackfillResult = { videos: number; paired: number }

export async function backfillLivePhotos(progress: (p: Record<string, unknown>) => Promise<void>, force = false): Promise<BackfillResult> {
  const marker = await readMarker()
  if (!force && marker?.livePhotosPaired) {
    await progress({ skipped: true, finished: true })
    return { videos: 0, paired: 0 }
  }
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(a).where(eq(a.type, 'video'))
  let videos = 0, paired = 0, lastId = '00000000-0000-0000-0000-000000000000'
  await progress({ videos, paired, total })
  for (;;) {
    const batch = await motionCandidates(lastId)
    if (!batch.length) break
    for (const row of batch) {
      lastId = row.id
      videos++
      const video = await readContentId(row)
      for (const s of await stillCandidates(video)) {
        const still = await readContentId(s)
        if (isLivePair(still, video) && (await linkHalves(still, video))) { paired++; break }
      }
      if (videos % 25 === 0) await progress({ videos, paired, total })
    }
  }
  if (marker) await writeMarker({ ...marker, livePhotosPaired: true })
  await progress({ videos, paired, total, finished: true })
  return { videos, paired }
}
