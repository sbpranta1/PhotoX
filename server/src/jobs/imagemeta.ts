/**
 * One-off repair for photos whose EXIF was never read. Up to v0.7.0 the EXIF reader refused HEIC files
 * from iOS 18 and later (media/metadata.ts, exifReadable), so those photos were stored without their date,
 * camera, lens, place or Live Photo identifier. This reads them again, then pairs Live Photos and names
 * places with what it found. Runs once per server (vault marker) and can be re-run from the admin page.
 */
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'
import { readEncryptedHead } from '../lib/cryptfile'
import { readMarker, writeMarker } from '../lib/marker'
import { absPath, getLocation } from '../lib/storage'
import { readImageMeta, type MediaMeta } from '../media/metadata'
import { enqueue } from './queue'

/** Enough of a photo to hold its EXIF, including the Apple maker note. */
const HEAD_BYTES = 8 * 1024 * 1024
const a = schema.assets

/** Photos in the formats that were affected and were stored without any EXIF (every one of them when forced). */
const unread = (afterId: string, force: boolean) => db.select().from(a).where(and(
  gt(a.id, afterId), eq(a.type, 'image'), force ? undefined : isNull(a.exif),
  sql`${a.mimeType} in ('image/heic', 'image/heif', 'image/avif')`,
)).orderBy(asc(a.id)).limit(100)

/** What to change on `row` now that its EXIF is known. EXIF wins for the date; nothing set by hand is lost. */
export function metaPatch(row: Pick<Asset, 'width' | 'height' | 'latitude' | 'livePhotoCid' | 'cameraMake'>, m: MediaMeta): Partial<Asset> {
  const p: Partial<Asset> = {}
  if (m.takenAt) { p.takenAt = m.takenAt; p.tzOffsetMin = m.tzOffsetMin ?? null }
  if (row.width == null && m.width) { p.width = m.width; p.height = m.height ?? null }
  if (row.latitude == null && m.latitude != null && m.longitude != null) { p.latitude = m.latitude; p.longitude = m.longitude }
  if (!row.cameraMake) {
    Object.assign(p, {
      cameraMake: m.cameraMake ?? null, cameraModel: m.cameraModel ?? null, lensModel: m.lensModel ?? null,
      fNumber: m.fNumber ?? null, exposureTime: m.exposureTime ?? null, iso: m.iso ?? null, focalLength: m.focalLength ?? null,
    })
  }
  if (!row.livePhotoCid && m.contentId) p.livePhotoCid = m.contentId
  p.exif = m.exif ?? {}
  return p
}

export type MetaRefreshResult = { photos: number; updated: number }

export async function refreshImageMeta(progress: (p: Record<string, unknown>) => Promise<void>, force = false): Promise<MetaRefreshResult> {
  const marker = await readMarker()
  if (!force && marker?.imageMetaRefreshed) {
    await progress({ skipped: true, finished: true })
    return { photos: 0, updated: 0 }
  }
  let photos = 0, updated = 0, places = false, lastId = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    const batch = await unread(lastId, force)
    if (!batch.length) break
    for (const row of batch) {
      lastId = row.id
      photos++
      try {
        const path = absPath(await getLocation(row.storageLocationId), row.originalPath)
        const meta = await readImageMeta(await readEncryptedHead(path, Math.min(Number(row.sizeBytes), HEAD_BYTES)))
        const patch = metaPatch(row, meta)
        // Marking `exif` as read (even empty) keeps a photo that truly has none from being read every run.
        await db.update(a).set({ ...patch, updatedAt: new Date() }).where(eq(a.id, row.id))
        if (meta.takenAt || meta.cameraMake || meta.contentId) updated++
        if (patch.latitude != null) places = true
      } catch (e: any) {
        console.warn(`[meta] could not re-read ${row.id}: ${e?.message ?? e}`)
      }
      if (photos % 25 === 0) await progress({ photos, updated })
    }
  }
  const m = await readMarker()
  if (m) await writeMarker({ ...m, imageMetaRefreshed: true })
  // With identifiers and real dates in place, Live Photo halves can now find each other.
  await enqueue('livephotos.backfill', { force: true }, { priority: -1, maxAttempts: 2 })
  if (places) await enqueue('places.backfill', { all: false }, { priority: -2 })
  await progress({ photos, updated, finished: true })
  return { photos, updated }
}
