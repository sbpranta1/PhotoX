import { and, eq, gte, isNull, sql, type SQL } from 'drizzle-orm'
import { db, rows, schema } from '../db'
import type { Asset } from '../db/schema'
import { enqueue } from '../jobs/queue'
import { getSettings } from './settings'

/**
 * Duo: two people pair their libraries. Each sees the other's shared photos in their own timeline,
 * read-only, and the same file is never stored twice. See README "Duo".
 */
export type Partner = {
  duoId: string; id: string; name: string; email: string
  /** What the partner shares with me. */
  shareSince: string | null
  /** The partner copies what I share into their own library automatically. */
  autoSave: boolean
  /** What I share with the partner. */
  myShareSince: string | null
  myAutoSave: boolean
}

export async function partnerOf(uid: string): Promise<Partner | null> {
  if (!(await getSettings()).sharing.duoEnabled) return null
  const [r] = await rows<any>(sql`select d.id duo_id, p.user_id id, u.name, u.email, p.share_since::text share_since, p.auto_save,
      me.share_since::text my_share_since, me.auto_save my_auto_save
    from duo_members me
    join duos d on d.id = me.duo_id and d.status = 'active'
    join duo_members p on p.duo_id = me.duo_id and p.user_id <> me.user_id
    join users u on u.id = p.user_id and u.status = 'active'
    where me.user_id = ${uid} limit 1`)
  return r ? { duoId: r.duo_id, id: r.id, name: r.name, email: r.email, shareSince: r.share_since, autoSave: !!r.auto_save, myShareSince: r.my_share_since, myAutoSave: !!r.my_auto_save } : null
}

/** Rows of the partner's library they share with me: not trashed, archived or locked, and taken on/after their "share since" date. */
export function partnerShared(p: Pick<Partner, 'id' | 'shareSince'>): SQL {
  const a = schema.assets
  return and(eq(a.ownerId, p.id), isNull(a.deletedAt), eq(a.isArchived, false), eq(a.isLocked, false),
    p.shareSince ? gte(a.takenAt, `${p.shareSince} 00:00:00`) : undefined)!
}

/** I already have a row for the same file (in any state), so the partner's copy is hidden from my views. */
export const iHaveIt = (uid: string) => sql`exists (select 1 from assets mine where mine.owner_id = ${uid} and mine.checksum = ${schema.assets.checksum})`

/**
 * Give `ownerId` their own row for an existing file without storing it again. The new row points at the
 * same original, thumbnails and video rendition, and copies the processed metadata. Favorite, archive,
 * trash and lock stay per person. Edited renders are never shared (they belong to the other row).
 * Copying the still of a Live Photo copies its motion half too, and links the two copies.
 */
export async function cloneAsset(src: Asset, ownerId: string, opts: { filename?: string; takenAt?: string } = {}): Promise<{ asset: Asset; created: boolean }> {
  const mine = async () => (await db.select().from(schema.assets).where(and(eq(schema.assets.ownerId, ownerId), eq(schema.assets.checksum, src.checksum))).limit(1))[0]
  const existing = await mine()
  if (existing) return { asset: existing, created: false }
  const ready = src.status === 'ready'
  const [row] = await db.insert(schema.assets).values({
    ownerId, type: src.type, mimeType: src.mimeType, originalFilename: opts.filename ?? src.originalFilename, sizeBytes: src.sizeBytes,
    checksum: src.checksum, storageLocationId: src.storageLocationId, originalPath: src.originalPath,
    thumbPath: ready ? src.thumbPath : null, previewPath: ready ? src.previewPath : null, encodedVideoPath: src.encodedVideoPath, clipPath: ready ? src.clipPath : null,
    width: src.width, height: src.height, durationMs: src.durationMs, takenAt: src.takenAt, tzOffsetMin: src.tzOffsetMin,
    latitude: src.latitude, longitude: src.longitude, city: src.city, state: src.state, country: src.country,
    cameraMake: src.cameraMake, cameraModel: src.cameraModel, lensModel: src.lensModel, fNumber: src.fNumber, exposureTime: src.exposureTime,
    iso: src.iso, focalLength: src.focalLength, exif: src.exif, description: src.description, thumbhash: src.thumbhash, phash: src.phash,
    status: ready ? 'ready' : 'processing', livePhotoCid: src.livePhotoCid,
  }).onConflictDoNothing().returning()
  if (!row) return { asset: (await mine())!, created: false }
  if (!ready) await enqueue('asset.process', { assetId: row.id, transcode: false }, { priority: 10 })
  return { asset: await cloneMotionHalf(src, row), created: true }
}

/** The copy of a Live Photo still gets its own copy of the motion half, linked the same way. */
async function cloneMotionHalf(src: Asset, copy: Asset): Promise<Asset> {
  if (!src.livePhotoVideoId) return copy
  const [video] = await db.select().from(schema.assets).where(eq(schema.assets.id, src.livePhotoVideoId)).limit(1)
  if (!video) return copy
  const { asset: motion } = await cloneAsset(video, copy.ownerId)
  await db.update(schema.assets).set({ isLiveMotion: true, updatedAt: new Date() }).where(eq(schema.assets.id, motion.id))
  const [updated] = await db.update(schema.assets).set({ livePhotoVideoId: motion.id, updatedAt: new Date() })
    .where(eq(schema.assets.id, copy.id)).returning()
  return updated ?? copy
}

/** If the owner's partner turned on "Save automatically", give them their own row for this (shared) item. */
export async function autoSaveToPartner(assetId: string) {
  const [a] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  // The motion half travels with its still, never on its own.
  if (!a || a.status !== 'ready' || a.isLiveMotion) return
  const p = await partnerOf(a.ownerId)
  if (!p?.autoSave) return
  const [ok] = await db.select({ id: schema.assets.id }).from(schema.assets)
    .where(and(eq(schema.assets.id, a.id), partnerShared({ id: a.ownerId, shareSince: p.myShareSince })))
  if (ok) await cloneAsset(a, p.id)
}

/** Copy every item `uid`'s partner shares into `uid`'s own library (after turning on "Save automatically"). */
export async function saveAllFromPartner(uid: string): Promise<number> {
  const p = await partnerOf(uid)
  if (!p) return 0
  let n = 0
  for (;;) {
    const batch = await db.select().from(schema.assets).where(and(partnerShared(p), eq(schema.assets.isLiveMotion, false), sql`not ${iHaveIt(uid)}`)).limit(200)
    if (!batch.length) break
    for (const a of batch) if ((await cloneAsset(a, uid)).created) n++
  }
  return n
}

/** Another row anywhere on the server with this exact file, whose original is still on disk. */
export async function findStoredCopy(checksum: string, exists: (a: Asset) => Promise<boolean>): Promise<Asset | null> {
  const list = await db.select().from(schema.assets).where(and(eq(schema.assets.checksum, checksum), sql`${schema.assets.status} <> 'failed'`))
    .orderBy(sql`${schema.assets.status} = 'ready' desc`, schema.assets.createdAt).limit(5)
  for (const a of list) if (await exists(a)) return a
  return null
}
