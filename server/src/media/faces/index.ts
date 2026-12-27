/**
 * People: finding faces in a photo and deciding who they belong to.
 *
 * Everything here is opt-in and local. Nothing is uploaded anywhere, the two models sit in the data
 * folder (media/faces/models.ts), descriptors are encrypted at rest (media/faces/store.ts), and an admin
 * can wipe the lot with one button. The work runs from the stored preview rather than the original, on
 * its own single worker, so a Ryzen 5 with other things to do stays usable.
 *
 * Deliberately left out: anything in the Locked folder is never scanned, and a person only ever contains
 * faces from their owner's own library - a Duo partner's photos are not grouped into your People.
 */
import { and, asc, count, eq, gt, inArray, isNull, isNotNull, sql } from 'drizzle-orm'
import sharp from 'sharp'
import { db, schema } from '../../db'
import type { Asset } from '../../db/schema'
import { absPath, getLocation } from '../../lib/storage'
import { readStored } from '../../lib/stored'
import { getSettings } from '../../lib/settings'
import { rm } from 'node:fs/promises'
import { ALIGNED_SIZE, alignmentFor, warpAffine, type RgbImage } from './align'
import { AUTO_ASSIGN, bestMatch, centroid, clusterFaces, CLUSTER_MIN, type Candidate } from './cluster'
import { faceEngine, releaseEngine, usingTestEngine } from './engine'
import { deleteModels, modelsReady } from './models'
import { faceThumbPath, openEmbedding, sealEmbedding, writeFaceThumb } from './store'

/** A face smaller than this on the preview is a face in a crowd: too few pixels to tell anyone apart. */
export const MIN_FACE_PX = 40
/** Only the clearest faces of a person are kept in memory for matching. */
const MATCH_FACES_PER_PERSON = 24

export const facesSettingEnabled = async () => (await getSettings()).faces.enabled

/** On (by the admin) and actually able to run (models verified, or the test engine). */
export async function facesReady(): Promise<boolean> {
  if (!(await facesSettingEnabled())) return false
  return usingTestEngine() || modelsReady()
}

// ---------- detection ----------

/** The photo to look at: the stored preview, before any edits (edits can crop a face out). */
async function previewImage(a: Asset): Promise<RgbImage | null> {
  const rel = a.previewPath ?? a.thumbPath
  if (!rel) return null
  const loc = await getLocation(a.storageLocationId)
  const bytes = await readStored(absPath(loc, rel), 64 * 1024 * 1024).catch(() => null)
  if (!bytes) return null
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

/** Faces are only looked for in items that are really in the owner's visible library. */
export function scannable(a: Pick<Asset, 'isLocked' | 'isLiveMotion' | 'deletedAt' | 'status'>): boolean {
  return !a.isLocked && !a.isLiveMotion && !a.deletedAt && a.status === 'ready'
}

/**
 * Find the faces in one asset and file them. Replaces whatever was found before, so re-running after a
 * reprocess is safe; user corrections are re-applied by id where the same face is found again is not
 * attempted - a replaced face starts fresh, which is why this only runs when faces are missing.
 */
export async function detectFacesForAsset(assetId: string): Promise<number> {
  if (!(await facesReady())) return 0
  const [a] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!a || !scannable(a)) return 0
  // Videos get their poster frame, which is exactly what the preview derivative already is.
  const img = await previewImage(a)
  if (!img) return 0

  const engine = await faceEngine()
  const found = await engine.detect(img)
  const keep = found.filter((f) => Math.min(f.width, f.height) >= MIN_FACE_PX)

  await removeFacesOfAssets([a.id])
  if (!keep.length) return 0

  for (const f of keep) {
    const m = alignmentFor(f.landmarks)
    const aligned = warpAffine(img, m, ALIGNED_SIZE)
    const vector = await engine.embed(aligned)
    const [row] = await db.insert(schema.faces).values({
      assetId: a.id, ownerId: a.ownerId,
      x: f.x / img.width, y: f.y / img.height, w: f.width / img.width, h: f.height / img.height,
      score: f.score,
      landmarks: f.landmarks.map(([x, y]) => [x / img.width, y / img.height]),
      embedding: sealEmbedding(vector),
    }).returning({ id: schema.faces.id })
    const rel = faceThumbPath(a.ownerId, row!.id)
    await writeFaceThumb(a.storageLocationId, rel, aligned)
    await db.update(schema.faces).set({ thumbPath: rel }).where(eq(schema.faces.id, row!.id))
    await assignFace(row!.id, a.ownerId, vector)
  }
  invalidatePeople(a.ownerId)
  return keep.length
}

// ---------- assignment ----------

type PersonCache = { people: Candidate<string>[] }
const peopleCache = new Map<string, PersonCache>()
export const invalidatePeople = (ownerId?: string) => { ownerId ? peopleCache.delete(ownerId) : peopleCache.clear() }

/** Every person of this owner with their clearest descriptors, decrypted in memory only. */
async function loadPeople(ownerId: string): Promise<Candidate<string>[]> {
  const hit = peopleCache.get(ownerId)
  if (hit) return hit.people
  const rows = await db.select({ personId: schema.faces.personId, embedding: schema.faces.embedding, score: schema.faces.score })
    .from(schema.faces).where(and(eq(schema.faces.ownerId, ownerId), isNotNull(schema.faces.personId)))
    .orderBy(sql`${schema.faces.score} desc`)
  const byPerson = new Map<string, Float32Array[]>()
  for (const r of rows) {
    const list = byPerson.get(r.personId!) ?? []
    if (list.length >= MATCH_FACES_PER_PERSON) continue
    list.push(openEmbedding(r.embedding))
    byPerson.set(r.personId!, list)
  }
  const people = [...byPerson].map(([id, faces]) => ({ id, faces, centroid: centroid(faces) }))
  peopleCache.set(ownerId, { people })
  return people
}

/** People this face was explicitly taken out of; it must never be put back. */
async function rejectedFor(faceId: string): Promise<Set<string>> {
  const rows = await db.select({ personId: schema.faceRejections.personId }).from(schema.faceRejections).where(eq(schema.faceRejections.faceId, faceId))
  return new Set(rows.map((r) => r.personId))
}

/** Put a new face with the person it clearly matches, or leave it unassigned for the clustering pass. */
export async function assignFace(faceId: string, ownerId: string, vector: Float32Array): Promise<string | null> {
  const rejected = await rejectedFor(faceId)
  const people = (await loadPeople(ownerId)).filter((p) => !rejected.has(p.id))
  const match = bestMatch(vector, people, AUTO_ASSIGN)
  if (!match) return null
  await db.update(schema.faces).set({ personId: match.id }).where(eq(schema.faces.id, faceId))
  invalidatePeople(ownerId)
  return match.id
}

/**
 * The grouping pass over one owner's unknown faces. First anybody who clearly matches a person who
 * already exists joins them - that is what makes naming somebody pull in the photos of them that were
 * already looked at. Whoever is left is grouped with their own look-alikes into new unnamed people.
 *
 * Faces a person already owns are left alone, so a name someone typed - or a face they moved by hand -
 * is never undone by a later run, and a face taken out of somebody is never put back (face_rejections).
 */
export async function clusterUnassigned(ownerId: string): Promise<number> {
  let rows = await unknownFaces(ownerId)
  let joined = 0
  for (const r of rows) {
    if (await assignFace(r.id, ownerId, openEmbedding(r.embedding))) joined++
  }
  if (joined) rows = await unknownFaces(ownerId)
  if (rows.length < CLUSTER_MIN) {
    if (joined) invalidatePeople(ownerId)
    return 0
  }
  const vectors = rows.map((r) => openEmbedding(r.embedding))
  const groups = clusterFaces(vectors)
  let made = 0
  for (const g of groups) {
    const ids = g.map((i) => rows[i]!.id)
    const [person] = await db.insert(schema.people).values({ ownerId }).returning({ id: schema.people.id })
    const best = g.reduce((x, y) => (rows[y]!.score > rows[x]!.score ? y : x), g[0]!)
    await db.update(schema.faces).set({ personId: person!.id }).where(inArray(schema.faces.id, ids))
    await db.update(schema.people).set({ coverFaceId: rows[best]!.id }).where(eq(schema.people.id, person!.id))
    made++
  }
  if (made || joined) invalidatePeople(ownerId)
  return made
}

/** This owner's faces that belong to nobody yet, in items still in their library. */
async function unknownFaces(ownerId: string) {
  return db.select({ id: schema.faces.id, embedding: schema.faces.embedding, score: schema.faces.score })
    .from(schema.faces).innerJoin(schema.assets, eq(schema.assets.id, schema.faces.assetId))
    .where(and(eq(schema.faces.ownerId, ownerId), isNull(schema.faces.personId), isNull(schema.assets.deletedAt), eq(schema.assets.isLocked, false)))
}

/** Anyone left with no faces at all (after deletions or corrections) stops being a person. */
export async function pruneEmptyPeople(ownerId?: string) {
  await db.delete(schema.people).where(and(
    ownerId ? eq(schema.people.ownerId, ownerId) : undefined,
    sql`not exists (select 1 from faces where faces.person_id = people.id)`,
  ))
  if (ownerId) invalidatePeople(ownerId)
}

// ---------- housekeeping ----------

/** Delete face rows for these assets and the crops on disk. */
export async function removeFacesOfAssets(assetIds: string[]) {
  if (!assetIds.length) return
  const rows = await db.select({ id: schema.faces.id, thumbPath: schema.faces.thumbPath, assetId: schema.faces.assetId })
    .from(schema.faces).where(inArray(schema.faces.assetId, assetIds))
  if (!rows.length) return
  const locs = new Map((await db.select({ id: schema.assets.id, loc: schema.assets.storageLocationId }).from(schema.assets)
    .where(inArray(schema.assets.id, assetIds))).map((r) => [r.id, r.loc]))
  for (const r of rows) {
    const locId = locs.get(r.assetId)
    if (!r.thumbPath || !locId) continue
    await rm(absPath(await getLocation(locId), r.thumbPath), { force: true }).catch(() => {})
  }
  await db.delete(schema.faces).where(inArray(schema.faces.id, rows.map((r) => r.id)))
}

/**
 * Wipe every trace: people, faces, the crops on disk, the cached models and the loaded sessions. Called
 * by the admin "Delete all face data" button, and whenever the feature is switched off with that option.
 */
export async function deleteAllFaceData(opts: { models?: boolean } = {}) {
  const rows = await db.select({ thumbPath: schema.faces.thumbPath, loc: schema.assets.storageLocationId })
    .from(schema.faces).innerJoin(schema.assets, eq(schema.assets.id, schema.faces.assetId)).where(isNotNull(schema.faces.thumbPath))
  for (const r of rows) await rm(absPath(await getLocation(r.loc), r.thumbPath!), { force: true }).catch(() => {})
  await db.delete(schema.faces)
  await db.delete(schema.people)
  invalidatePeople()
  await releaseEngine()
  if (opts.models !== false) await deleteModels()
}

// ---------- backfill ----------

const ZERO_UUID = '00000000-0000-0000-0000-000000000000'

/** How much of the library has been looked at (for the admin page and the backfill job). */
export async function faceProgress(): Promise<{ done: number; total: number; people: number; faces: number; unassigned: number }> {
  const scanned = sql`exists (select 1 from faces where faces.asset_id = ${schema.assets.id})`
  const [{ total, done }] = await db.select({
    total: sql<number>`count(*)::int`,
    done: sql<number>`count(*) filter (where ${scanned})::int`,
  }).from(schema.assets).where(and(eq(schema.assets.status, 'ready'), eq(schema.assets.isLocked, false), eq(schema.assets.isLiveMotion, false), isNull(schema.assets.deletedAt)))
  const [{ n: people }] = await db.select({ n: count() }).from(schema.people)
  const [{ n: faces }] = await db.select({ n: count() }).from(schema.faces)
  const [{ n: unassigned }] = await db.select({ n: count() }).from(schema.faces).where(isNull(schema.faces.personId))
  return { done, total, people: Number(people), faces: Number(faces), unassigned: Number(unassigned) }
}

/**
 * Look through the whole library once. Stops the moment the feature is switched off (the job ends
 * cleanly and the next enable starts again from where it got to, because finished assets already have
 * their faces).
 */
export async function backfillFaces(progress: (p: Record<string, unknown>) => Promise<void>) {
  if (!(await facesReady())) { await progress({ stopped: 'Face grouping is off' }); return }
  const base = await faceProgress()
  let done = base.done, scanned = 0, lastId = ZERO_UUID
  await progress({ done, total: base.total })
  for (;;) {
    if (!(await facesSettingEnabled())) { await progress({ done, total: base.total, paused: true }); return }
    const batch = await db.select({ id: schema.assets.id }).from(schema.assets)
      .where(and(
        eq(schema.assets.status, 'ready'), eq(schema.assets.isLocked, false), eq(schema.assets.isLiveMotion, false),
        isNull(schema.assets.deletedAt), gt(schema.assets.id, lastId),
        sql`not exists (select 1 from faces where faces.asset_id = ${schema.assets.id})`,
      )).orderBy(asc(schema.assets.id)).limit(25)
    if (!batch.length) break
    for (const row of batch) {
      lastId = row.id
      await detectFacesForAsset(row.id).catch((e) => console.warn(`[faces] ${row.id}:`, e?.message ?? e))
      done++; scanned++
      if (scanned % 10 === 0) await progress({ done, total: base.total })
    }
  }
  for (const { ownerId } of await db.selectDistinct({ ownerId: schema.faces.ownerId }).from(schema.faces)) {
    await clusterUnassigned(ownerId)
  }
  await pruneEmptyPeople()
  await progress({ done, total: base.total, finished: true })
}
