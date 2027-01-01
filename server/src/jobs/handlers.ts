import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { and, asc, eq, gt, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { db, rows, schema } from '../db'
import { assetFiles, releaseFiles } from '../lib/blobs'
import { autoSaveToPartner, saveAllFromPartner } from '../lib/duo'
import { audit } from '../lib/audit'
import { getSettings } from '../lib/settings'
import { absPath, diskUsage, getLocation, getLocations, invalidateLocations } from '../lib/storage'
import { encryptFile, isEncrypted } from '../lib/cryptfile'
import { readMarker, writeMarker } from '../lib/marker'
import { allowPlaintext, storedSize } from '../lib/stored'
import { backfillLivePhotos } from './livephotos'
import { refreshImageMeta } from './imagemeta'
import { withMotionHalves } from '../media/live'
import { hashAsset, markFailed, processAsset } from '../media/process'
import { backfillPlaces, downloadDataset } from '../media/geocode'
import { backfillFaces, clusterUnassigned, detectFacesForAsset, facesReady, pruneEmptyPeople, removeFacesOfAssets } from '../media/faces'
import { downloadModels } from '../media/faces/models'
import { usingTestEngine } from '../media/faces/engine'
import { backfillSmart, embedAsset, smartReady } from '../media/smart'
import { makeClip, videosWithoutClip } from '../media/clip'
import { downloadSmartModels } from '../media/smart/models'
import { usingTestSmartEngine } from '../media/smart/engine'
import { dropStagedArchives, runImport } from '../lib/importer'
import { cleanupImports } from '../routes/imports'
import { cleanupOldJobs, enqueue, enqueueMany, hasActiveJob, onJobFailed, registerJob } from './queue'
import { runBackup } from './backup'
import { runCreation, type CreatePayload } from '../media/create'
import { usingTestCreateEngine } from '../media/create/engine'
import { downloadCreateModels } from '../media/create/models'

/**
 * Remove asset rows. Their files go too, unless another row (a Duo partner, another upload of the same
 * file) still uses them. Deleting the still of a Live Photo deletes its motion half with it.
 */
export async function deleteAssetsPermanently(ids: string[]) {
  if (!ids.length) return
  const all = await withMotionHalves(ids)
  // Face crops are not referenced by the asset row, so they are removed before the rows go.
  await removeFacesOfAssets(all)
  const list = await db.delete(schema.assets).where(inArray(schema.assets.id, all)).returning()
  const byLoc = new Map<string, string[]>()
  for (const a of list) byLoc.set(a.storageLocationId, [...(byLoc.get(a.storageLocationId) ?? []), ...assetFiles(a)])
  for (const [loc, rels] of byLoc) await releaseFiles(loc, rels)
}

/**
 * Point rows that hold the same file (same SHA-1) at one stored copy and delete the extra copies.
 * Only rows in the same library location are merged. `owners` limits which rows start a merge (Duo).
 */
export async function mergeDuplicateFiles(owners: string[] | null, progress: (p: Record<string, unknown>) => Promise<void>) {
  const groups = await rows<{ checksum: string }>(sql`select checksum from assets
    ${owners ? sql`where checksum in (select checksum from assets where owner_id in ${owners})` : sql``}
    group by checksum, storage_location_id having count(distinct original_path) > 1`)
  let done = 0, merged = 0, freedBytes = 0
  await progress({ done, total: groups.length, merged, freedBytes })
  for (const { checksum } of groups) {
    const list = await db.select().from(schema.assets).where(eq(schema.assets.checksum, checksum))
    const byLoc = new Map<string, typeof list>()
    for (const a of list) byLoc.set(a.storageLocationId, [...(byLoc.get(a.storageLocationId) ?? []), a])
    for (const [locId, same] of byLoc) {
      if (new Set(same.map((a) => a.originalPath)).size < 2) continue
      const loc = await getLocation(locId)
      // Keep a processed copy whose file is really there and the right size; prefer one with a video rendition.
      const ranked = [...same].sort((x, y) => Number(y.status === 'ready') - Number(x.status === 'ready')
        || Number(!!y.encodedVideoPath) - Number(!!x.encodedVideoPath) || x.createdAt.getTime() - y.createdAt.getTime())
      let keep: (typeof list)[number] | null = null
      for (const a of ranked) {
        if (a.status === 'ready' && (await storedSize(absPath(loc, a.originalPath))) === Number(a.sizeBytes)) { keep = a; break }
      }
      if (!keep) continue
      const others = same.filter((a) => a.originalPath !== keep!.originalPath)
      // The clip is the same few seconds whichever copy made it: keep any one that exists. A failed
      // attempt ('') is not carried over, so the merged rows get another try.
      const clipPath = keep.clipPath || others.find((a) => a.clipPath)?.clipPath || null
      await db.update(schema.assets).set({
        originalPath: keep.originalPath, thumbPath: keep.thumbPath, previewPath: keep.previewPath,
        encodedVideoPath: keep.encodedVideoPath, clipPath, updatedAt: new Date(),
      }).where(inArray(schema.assets.id, [keep.id, ...others.map((a) => a.id)]))
      freedBytes += await releaseFiles(locId, others.flatMap((a) => [a.originalPath, a.thumbPath, a.previewPath, a.encodedVideoPath, a.clipPath !== clipPath ? a.clipPath : null]))
      merged += others.length
    }
    done++
    if (done % 20 === 0) await progress({ done, total: groups.length, merged, freedBytes })
  }
  await progress({ done, total: groups.length, merged, freedBytes, finished: true })
  return { merged, freedBytes }
}

export function registerHandlers() {
  registerJob('asset.process', async ({ assetId }) => {
    await processAsset(assetId)
    await autoSaveToPartner(assetId)
    // Videos get a few silent seconds that autoplay in the grid. Cheap, in its own one-worker lane.
    const [a] = await db.select({ type: schema.assets.type, clipPath: schema.assets.clipPath }).from(schema.assets).where(eq(schema.assets.id, assetId))
    if (a?.type === 'video' && a.clipPath === null) await enqueue('video.clip', { assetId }, { priority: -2, maxAttempts: 2 })
    // Videos are not converted here: that happens while someone watches, only when needed (media/stream.ts).
    // People (opt-in): looking for faces comes last and lowest, after the photo is already usable.
    if (await facesReady()) await enqueue('faces.detect', { assetId }, { priority: -5, maxAttempts: 2 })
    // Smart search (opt-in): same idea, its own lane.
    if (await smartReady()) await enqueue('smart.embed', { assetId }, { priority: -5, maxAttempts: 2 })
  })
  onJobFailed('asset.process', async ({ assetId }) => markFailed(assetId))
  registerJob('asset.hash', async ({ assetId }) => hashAsset(assetId))
  registerJob('video.clip', async ({ assetId, force }, { job }) => {
    const final = job.attempts >= job.maxAttempts
    if ((await makeClip(assetId, !!force, final)) === 'failed' && !final) throw new Error(`Preview clip for ${assetId} failed, trying again`)
  })
  // Libraries from before v0.9: queue a clip for every video, newest first, below new uploads.
  registerJob('clips.backfill', async (_p, { progress }) => {
    const list = await videosWithoutClip()
    await enqueueMany('video.clip', list.map((r) => ({ assetId: r.id })), { priority: -4, maxAttempts: 2 })
    await progress({ queued: list.length, finished: true })
  })
  // Older versions converted every video after upload. Jobs of that kind still in the queue finish at once.
  registerJob('video.transcode', async () => {})

  registerJob('geodata.download', async ({ dataset }, { progress }) => {
    const { geocoding } = await getSettings()
    const ds = dataset ?? geocoding.dataset
    await progress({ step: `Downloading ${ds} from GeoNames` })
    await downloadDataset(ds)
    await enqueue('places.backfill', { all: true }, { priority: -2 })
  })
  registerJob('places.backfill', async ({ all }, { progress }) => { await backfillPlaces(!!all, progress) })

  registerJob('faces.model.download', async (_p, { progress }) => {
    // The stand-in detector needs no model files (tests and the smoke run that way).
    if (!usingTestEngine()) await downloadModels(progress)
    await enqueue('faces.backfill', {}, { priority: -6 })
  })
  registerJob('faces.detect', async ({ assetId }) => {
    const found = await detectFacesForAsset(assetId)
    // One new face is rarely a new person on its own; the grouping pass decides, in its own job.
    if (found && !(await hasActiveJob('faces.cluster'))) await enqueue('faces.cluster', {}, { priority: -6, runAt: new Date(Date.now() + 60_000) })
  })
  registerJob('faces.cluster', async () => {
    for (const { ownerId } of await db.selectDistinct({ ownerId: schema.faces.ownerId }).from(schema.faces)) await clusterUnassigned(ownerId)
    await pruneEmptyPeople()
  })
  registerJob('faces.backfill', async (_p, { progress }) => { await backfillFaces(progress) })

  registerJob('smart.model.download', async (_p, { progress }) => {
    if (!usingTestSmartEngine()) await downloadSmartModels(progress)
    if (!(await hasActiveJob('smart.backfill'))) await enqueue('smart.backfill', {}, { priority: -6 })
  })
  registerJob('smart.embed', async ({ assetId }) => { await embedAsset(assetId) })
  registerJob('smart.backfill', async (_p, { progress }) => { await backfillSmart(progress) })

  // Create tab: one creation at a time, saved into the owner's library (media/create/index.ts).
  registerJob('create.render', async (payload, { progress }) => { await runCreation(payload as CreatePayload, progress) })
  registerJob('create.model.download', async (_p, { progress }) => {
    if (!usingTestCreateEngine()) await downloadCreateModels(progress)
  })

  registerJob('trash.purge', async () => {
    const { library } = await getSettings()
    const cutoff = new Date(Date.now() - library.trashRetentionDays * 86400_000)
    for (;;) {
      const batch = await db.select({ id: schema.assets.id }).from(schema.assets)
        .where(and(isNotNull(schema.assets.deletedAt), lt(schema.assets.deletedAt, cutoff))).limit(200)
      if (!batch.length) break
      await deleteAssetsPermanently(batch.map((b) => b.id))
    }
  })

  registerJob('maintenance', async () => {
    await cleanupOldJobs()
    await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()))
    await db.delete(schema.auditLog).where(lt(schema.auditLog.createdAt, new Date(Date.now() - 365 * 86400_000)))
  })

  /** Copy every asset (original + thumbnails) from one location to another, verify, repoint, then optionally delete source. */
  registerJob('storage.move', async ({ fromId, toId, deleteSource }, { progress }) => {
    const from = await getLocation(fromId), to = await getLocation(toId)
    const [{ total, bytes }] = await db.select({ total: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(size_bytes),0)::float8` })
      .from(schema.assets).where(eq(schema.assets.storageLocationId, fromId))
    const free = (await diskUsage(to.path))?.freeBytes ?? 0
    if (free < bytes * 1.1) throw new Error(`Not enough free space on ${to.path}: need ~${Math.round(bytes / 1e9)} GB`)
    let done = 0, moved = 0, lastId = '00000000-0000-0000-0000-000000000000'
    await progress({ done, total, bytesTotal: bytes, from: from.path, to: to.path })
    for (;;) {
      const batch = await db.select().from(schema.assets)
        .where(and(eq(schema.assets.storageLocationId, fromId), gt(schema.assets.id, lastId)))
        .orderBy(asc(schema.assets.id)).limit(100)
      if (!batch.length) break
      for (const a of batch) {
        lastId = a.id
        const rels = assetFiles(a)
        for (const rel of rels) {
          const src = absPath(from, rel), dst = absPath(to, rel)
          const [s1, s0] = await Promise.all([stat(src).catch(() => null), stat(dst).catch(() => null)])
          // Shared files (Duo / same upload twice) are copied once: the first row moved brings them along.
          if (s0 && (!s1 || s0.size === s1.size)) continue
          if (!s1) throw new Error(`Missing file ${rel}`)
          await mkdir(dirname(dst), { recursive: true })
          await copyFile(src, dst)
          if ((await stat(dst)).size !== s1.size) throw new Error(`Size mismatch copying ${rel}`)
        }
        await db.update(schema.assets).set({ storageLocationId: toId }).where(eq(schema.assets.id, a.id))
        // Only remove source files no row at the old location still points at.
        if (deleteSource) await releaseFiles(fromId, rels)
        done++; moved += a.sizeBytes
        if (done % 25 === 0) await progress({ done, total, bytesDone: moved, bytesTotal: bytes, from: from.path, to: to.path })
      }
    }
    await progress({ done, total, bytesDone: moved, bytesTotal: bytes, from: from.path, to: to.path, finished: true })
    invalidateLocations()
    await audit(null, 'storage.move.completed', { targetType: 'storage', targetId: toId, details: { from: from.path, to: to.path, assets: done } })
  })

  registerJob('storage.dedupe', async (_p, { progress }) => {
    const r = await mergeDuplicateFiles(null, progress)
    await audit(null, 'storage.dedupe.completed', { targetType: 'storage', details: r })
  })
  registerJob('duo.merge', async ({ userIds }, { progress }) => {
    const r = await mergeDuplicateFiles(userIds, progress)
    await audit(null, 'duo.merge.completed', { targetType: 'duo', details: { ...r, userIds } })
  })
  registerJob('duo.autosave', async ({ userId }, { progress }) => {
    const saved = await saveAllFromPartner(userId)
    await progress({ saved, finished: true })
  })

  registerJob('backup.run', async ({ trigger }) => runBackup(trigger ?? 'manual'))

  registerJob('vault.migrate', async (_p, { progress }) => {
    const r = await encryptExistingFiles(progress)
    await audit(null, 'vault.files_encrypted', { targetType: 'storage', details: r })
  })
  registerJob('uploads.cleanup', async () => { await cleanupUploads(); await cleanupImports() })
  // One attempt only: a half-done import resumes from its checkpoint when the user presses Start again.
  registerJob('import.run', async ({ importId }) => runImport(importId))
  registerJob('livephotos.backfill', async ({ force }, { progress }) => { await backfillLivePhotos(progress, !!force) })
  registerJob('images.meta', async ({ force }, { progress }) => { await refreshImageMeta(progress, !!force) })

  registerJob('user.delete', async ({ userId }) => deleteUserCompletely(userId))
}

/**
 * Remove a user and everything that belongs to them. Deleting the user row cascades to every table that
 * references it (sessions, API keys, passkeys, recovery codes, albums, album membership, shared links,
 * Duo membership, people, faces, import and upload sessions), and an album someone else owns only loses
 * them as a member. Files on disk are the part the database cannot do: the assets' own files, and any
 * staging file a half-finished upload or import left behind.
 */
export async function deleteUserCompletely(userId: string) {
  for (;;) {
    const batch = await db.select({ id: schema.assets.id }).from(schema.assets).where(eq(schema.assets.ownerId, userId)).limit(200)
    if (!batch.length) break
    await deleteAssetsPermanently(batch.map((b) => b.id))
  }
  const staging = await db.delete(schema.uploadSessions).where(eq(schema.uploadSessions.userId, userId)).returning()
  for (const u of staging) await rm(u.stagingPath, { force: true })
  // Takeout parts a half-finished import left behind: the rows go with the user row, the files do not.
  for (const s of await db.select().from(schema.importSessions).where(eq(schema.importSessions.userId, userId))) await dropStagedArchives(s)
  await db.delete(schema.users).where(eq(schema.users.id, userId))
}

/**
 * One-off job after upgrading a library from before v0.5: encrypt every stored file in place (originals,
 * thumbnails, previews, video renditions). Each file is replaced atomically, so the job can be stopped and
 * resumed. When nothing plain is left, plain files are refused from then on.
 */
export async function encryptExistingFiles(progress: (p: Record<string, unknown>) => Promise<void>) {
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(schema.assets)
  let done = 0, encrypted = 0, missing = 0, bytes = 0
  let lastId = '00000000-0000-0000-0000-000000000000'
  const seen = new Set<string>()
  await progress({ done, total, encrypted })
  for (;;) {
    const batch = await db.select().from(schema.assets).where(gt(schema.assets.id, lastId)).orderBy(asc(schema.assets.id)).limit(100)
    if (!batch.length) break
    for (const a of batch) {
      lastId = a.id
      const loc = await getLocation(a.storageLocationId)
      for (const rel of assetFiles(a)) {
        const abs = absPath(loc, rel)
        if (seen.has(abs)) continue
        seen.add(abs)
        const st = await stat(abs).catch(() => null)
        if (!st) { missing++; continue }
        if (await isEncrypted(abs)) continue
        await encryptFile(abs, abs, { sync: true })
        encrypted++; bytes += st.size
      }
      done++
      if (done % 25 === 0) await progress({ done, total, encrypted, missing, bytes })
    }
  }
  const m = await readMarker()
  if (m) await writeMarker({ ...m, filesEncrypted: true })
  allowPlaintext(false)
  await progress({ done, total, encrypted, missing, bytes, finished: true })
  return { files: encrypted, bytes, missing }
}

/** Remove resumable uploads nobody finished within a day, and stray staging files. */
export async function cleanupUploads(maxAgeMs = 24 * 3600_000) {
  const cutoff = new Date(Date.now() - maxAgeMs)
  const stale = await db.delete(schema.uploadSessions).where(lt(schema.uploadSessions.updatedAt, cutoff)).returning()
  for (const s of stale) await rm(s.stagingPath, { force: true })
  const live = new Set((await db.select({ p: schema.uploadSessions.stagingPath }).from(schema.uploadSessions)).map((r) => r.p))
  for (const loc of await getLocations()) {
    const dir = absPath(loc, '.tmp')
    let names: string[] = []
    try { names = await readdir(dir) } catch { continue }
    for (const n of names) {
      const p = join(dir, n)
      if (live.has(p)) continue
      const st = await stat(p).catch(() => null)
      if (st && st.mtimeMs < cutoff.getTime()) await rm(p, { recursive: true, force: true })
    }
  }
  return stale.length
}
