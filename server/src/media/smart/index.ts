/**
 * Smart search: finding photos by what is in them, and look-alike photos that are not exact copies.
 *
 * Every photo (and every video, by its poster frame) gets one CLIP vector from its stored preview. A
 * search is turned into a vector with the text half of the same model, and the photos whose vectors
 * point the same way are the matches - so "beach", "food", "screenshot" or "dog in the snow" work with
 * no tags and nothing typed in by anybody. Two photos of the same moment have vectors that point almost
 * exactly the same way, which is what the Duplicates page uses on top of the picture hashes.
 *
 * Opt-in and local like People: the model sits in the data folder, vectors are encrypted at rest with
 * their own vault key, the Locked folder is never looked at, and an admin can wipe everything at once.
 * The vectors of the whole library are held in memory (512 bytes a photo: 25 MB for 50,000), so a search
 * is one pass over a flat array and takes milliseconds.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { and, asc, count, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import { db, schema } from '../../db'
import type { Asset } from '../../db/schema'
import { absPath, getLocation } from '../../lib/storage'
import { readStored } from '../../lib/stored'
import { getSettings } from '../../lib/settings'
import { subkey } from '../../lib/vault'
import { releaseSmartEngine, smartEngine, usingTestSmartEngine, type SmartEngine } from './engine'
import { deleteSmartModels, MODEL_ID, smartModelsReady } from './models'
import { DIM, groupPairs, l2normalise, pack, quantise, similarPairs, unpack, VectorIndex, type Quantised } from './vectors'

// ---------- switches ----------

export const smartSettings = async () => (await getSettings()).smart

/** On (by the admin) and able to run (model verified, or the test engine). */
export async function smartReady(): Promise<boolean> {
  if (!(await smartSettings()).enabled) return false
  return usingTestSmartEngine() || smartModelsReady()
}

const engine = async () => smartEngine((await smartSettings()).gpu)

/** Same rule as People: only items really in somebody's visible library, never the Locked folder. */
export function indexable(a: Pick<Asset, 'isLocked' | 'isLiveMotion' | 'deletedAt' | 'status'>): boolean {
  return !a.isLocked && !a.isLiveMotion && !a.deletedAt && a.status === 'ready'
}

// ---------- storage ----------

const PREFIX = 'sv:v1:'

/** Quantised vector -> `sv:v1:<iv>.<tag>.<ciphertext>` (base64url), AES-256-GCM under the vault smart key. */
export function sealVector(v: Quantised): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', subkey('smart'), iv)
  const ct = Buffer.concat([c.update(pack(v)), c.final()])
  return `${PREFIX}${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`
}

export function openVector(value: string): Quantised {
  if (!value.startsWith(PREFIX)) throw new Error('Not a sealed smart-search vector')
  const [iv, tag, ct] = value.slice(PREFIX.length).split('.').map((p) => Buffer.from(p, 'base64url'))
  const d = createDecipheriv('aes-256-gcm', subkey('smart'), iv!)
  d.setAuthTag(tag!)
  return unpack(Buffer.concat([d.update(ct!), d.final()]))
}

// ---------- the in-memory index ----------

let indexP: Promise<VectorIndex> | null = null

/** Every stored vector of the current model, decrypted into memory once and kept up to date after that. */
export function smartIndex(): Promise<VectorIndex> {
  indexP ??= (async () => {
    const ix = new VectorIndex()
    const list = await db.select({ id: schema.assetEmbeddings.assetId, owner: schema.assetEmbeddings.ownerId, v: schema.assetEmbeddings.vector })
      .from(schema.assetEmbeddings).where(eq(schema.assetEmbeddings.model, MODEL_ID))
    for (const r of list) {
      try { ix.set(r.id, r.owner, openVector(r.v)) } catch { /* unreadable row: re-indexed by the next sweep */ }
    }
    return ix
  })().catch((e) => { indexP = null; throw e })
  return indexP
}

/** Forget the in-memory copy (vault locked, rows removed); it is rebuilt from the database when next needed. */
export const invalidateSmartIndex = () => { indexP = null; pairCache = null }

/** The picture the vector is made from: the stored preview (videos: their poster frame). */
async function previewBytes(a: Asset): Promise<Buffer | null> {
  const rel = a.previewPath ?? a.thumbPath
  if (!rel) return null
  const loc = await getLocation(a.storageLocationId)
  return readStored(absPath(loc, rel), 64 * 1024 * 1024).catch(() => null)
}

/** Make (or redo) the vector of one asset. False when it is not something that gets indexed. */
export async function embedAsset(assetId: string): Promise<boolean> {
  if (!(await smartReady())) return false
  const [a] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!a || !indexable(a)) return false
  const bytes = await previewBytes(a)
  if (!bytes) return false
  const q = quantise(await (await engine()).embedImage(bytes))
  const vector = sealVector(q)
  await db.insert(schema.assetEmbeddings).values({ assetId: a.id, ownerId: a.ownerId, model: MODEL_ID, vector })
    .onConflictDoUpdate({ target: schema.assetEmbeddings.assetId, set: { ownerId: a.ownerId, model: MODEL_ID, vector, createdAt: new Date() } })
  // Locked or trashed while the model was busy: the lock's delete may already have run, so undo our insert.
  const [now] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!now || !indexable(now)) { await removeSmartOfAssets([assetId]); return false }
  if (indexP) (await indexP).set(a.id, a.ownerId, q)
  return true
}

/** Drop the vectors of these assets (moved to the Locked folder). Deleting an asset drops its row by itself. */
export async function removeSmartOfAssets(assetIds: string[]) {
  if (!assetIds.length) return
  const gone = await db.delete(schema.assetEmbeddings).where(inArray(schema.assetEmbeddings.assetId, assetIds)).returning({ id: schema.assetEmbeddings.assetId })
  if (gone.length) invalidateSmartIndex()
}

// ---------- search ----------

/**
 * CLIP gives every picture a slight lean towards any text at all, stronger for some pictures than
 * others (a busy photo "matches" everything a little). The lean is measured with phrases that say
 * nothing ("a photo") and subtracted, which turns a muddle of scores around 0.2-0.3 into a clear
 * split: real matches end up above zero, everything else below.
 */
const NEUTRAL = ['a photo', 'a picture', 'an image', 'a photo of something', 'a photo of a thing']
const neutralOf = new WeakMap<SmartEngine, Promise<Float32Array>>()
function neutral(e: SmartEngine): Promise<Float32Array> {
  let p = neutralOf.get(e)
  if (!p) {
    p = (async () => {
      const sum = new Float32Array(DIM)
      for (const t of NEUTRAL) { const v = await e.embedText(t); for (let i = 0; i < DIM; i++) sum[i]! += v[i]! }
      return l2normalise(sum)
    })()
    neutralOf.set(e, p)
  }
  return p
}

/** Lowest debiased score that counts as a match. */
export const SEARCH_MIN = 0.018
/** ...and at least this share of the best score, so a strong match does not drag weak ones along. */
export const SEARCH_RELATIVE = 0.45
const SEARCH_MAX = 3000

const queryCache = new Map<string, Float32Array>()
export async function queryVector(e: SmartEngine, text: string): Promise<Float32Array> {
  const key = `${e.provider}:${text.toLowerCase()}`
  const hit = queryCache.get(key)
  if (hit) return hit
  const [qv, nv] = await Promise.all([e.embedText(text), neutral(e)])
  const d = new Float32Array(DIM)
  for (let i = 0; i < DIM; i++) d[i] = qv[i]! - nv[i]!
  if (queryCache.size > 300) queryCache.delete(queryCache.keys().next().value!)
  queryCache.set(key, d)
  return d
}

/** Rows of `ix` owned by one of `owners` whose score against `d` passes the cut, best first. */
export function rankRows(ix: VectorIndex, d: Float32Array, owners: Set<string>, opts: { min?: number; relative?: number; max?: number } = {}) {
  const { min = SEARCH_MIN, relative = SEARCH_RELATIVE, max = SEARCH_MAX } = opts
  const hits: { id: string; score: number }[] = []
  for (let r = 0; r < ix.size; r++) {
    if (!owners.has(ix.owners[r]!)) continue
    const s = ix.score(d, r)
    if (s >= min) hits.push({ id: ix.ids[r]!, score: s })
  }
  hits.sort((x, y) => y.score - x.score)
  const top = hits[0]?.score ?? 0
  return hits.filter((h) => h.score >= top * relative).slice(0, max)
}

/**
 * A single word with a digit in it ("IMG_1234", "2019", "DSC00042.jpg") is a file name or a year, not a
 * description; asking the model about it only drags in noise, so those are left to the word search.
 */
export const looksLikeName = (t: string) => !/\s/.test(t.trim()) && /\d/.test(t)

/**
 * Photos in these owners' libraries that look like `text`, best match first. Empty when Smart search is
 * off or the text is blank. The caller still applies the usual library rules (trash, Locked, Duo) in SQL.
 */
export async function searchSmart(owners: string[], text: string): Promise<{ id: string; score: number }[]> {
  const t = text.trim().slice(0, 200)
  if (!t || looksLikeName(t) || !(await smartReady())) return []
  const [e, ix] = await Promise.all([engine(), smartIndex()])
  if (!ix.size) return []
  return rankRows(ix, await queryVector(e, t), new Set(owners))
}

// ---------- look-alikes ----------

export type LookAlikeItem = { id: string; takenAt: string; phash: string | null }

/**
 * How close two vectors must be at each strictness of the Duplicates page (its `threshold`, the number
 * of hash bits allowed to differ). `copy` pairs count anywhere in the library (an edited or re-saved
 * copy); `burst` pairs only when the photos were taken within `burstMinutes` of each other (several
 * shots of the same moment). Measured on real photos: a crop + brightness edit 0.96 (15 hash bits apart,
 * which the hashes alone never group), two shots of the same moment 0.95, a small re-saved copy 0.92 (the
 * hashes catch that one), a black-and-white copy 0.86 (so do the hashes), while different photos of the
 * same kind of thing (two meals, two city views) stayed below 0.78.
 */
export function smartCuts(threshold: number): { copy: number; burst: number | null; burstMinutes: number } {
  if (threshold <= 2) return { copy: 0.97, burst: null, burstMinutes: 0 }
  if (threshold <= 6) return { copy: 0.945, burst: 0.9, burstMinutes: 5 }
  return { copy: 0.92, burst: 0.85, burstMinutes: 60 }
}

/**
 * Join hash groups and vector pairs into groups. A pair found by its vectors only joins two groups when
 * they stay alike as a whole (the pair's similarity measured between the groups' first members is not
 * far below the cut), so a run of "a bit like the previous one" cannot chain a hundred different
 * screenshots into one group.
 */
export function mergeLookAlikes(n: number, hashGroups: number[][], pairs: [number, number, number][], sim: (a: number, b: number) => number, slack = 0.04, maxGroup = 60): number[][] {
  const parent = Int32Array.from({ length: n }, (_, i) => i)
  const size = new Int32Array(n).fill(1)
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]! } return i }
  const join = (a: number, b: number) => {
    const ra = find(a), rb = find(b)
    if (ra === rb) return
    const [big, small] = size[ra]! >= size[rb]! ? [ra, rb] : [rb, ra]
    parent[small] = big; size[big]! += size[small]!
  }
  for (const g of hashGroups) for (let i = 1; i < g.length; i++) join(g[0]!, g[i]!)
  for (const [a, b, s] of [...pairs].sort((x, y) => y[2] - x[2])) {
    const ra = find(a), rb = find(b)
    if (ra === rb) continue
    if (size[ra]! + size[rb]! > maxGroup) continue
    if (sim(ra, rb) < s - slack) continue
    join(a, b)
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) { const r = find(i); const g = groups.get(r); g ? g.push(i) : groups.set(r, [i]) }
  return [...groups.values()].filter((g) => g.length > 1)
}

let pairCache: { version: number; key: string; pairs: [number, number, number][] } | null = null

/**
 * Look-alike groups over `items` (indices into it), from the picture hashes within `threshold` bits
 * and, when Smart search is on, from the vectors as well. Items without a vector or hash simply take
 * part through whichever they have.
 */
export async function lookAlikeGroups(items: LookAlikeItem[], hashGroups: number[][], threshold: number): Promise<{ groups: number[][]; smart: boolean }> {
  if (!(await smartReady())) return { groups: hashGroups, smart: false }
  const ix = await smartIndex()
  const cuts = smartCuts(threshold)
  const toRow: number[] = [], toItem = new Map<number, number>()
  items.forEach((it, i) => { const r = ix.row(it.id); if (r !== undefined) { toItem.set(r, i); toRow[i] = r } })
  const rows = [...toItem.keys()]
  if (rows.length < 2) return { groups: hashGroups, smart: true }
  const time = (i: number) => Date.parse(items[i]!.takenAt)
  const order = [...toItem.entries()].sort((x, y) => time(x[1]) - time(y[1])).map(([r]) => r)
  const min = Math.min(cuts.copy, cuts.burst ?? 1)
  const key = `${min}:${rows.length}:${rows[0]}:${rows[rows.length - 1]}`
  let raw: [number, number, number][]
  if (pairCache && pairCache.version === ix.version && pairCache.key === key) raw = pairCache.pairs
  else {
    raw = similarPairs(ix, rows, { min, order, window: 12 })
    pairCache = { version: ix.version, key, pairs: raw }
  }
  const pairs: [number, number, number][] = []
  for (const [ra, rb, s] of raw) {
    const a = toItem.get(ra), b = toItem.get(rb)
    if (a === undefined || b === undefined) continue
    const ok = s >= cuts.copy || (cuts.burst !== null && s >= cuts.burst && Math.abs(time(a) - time(b)) <= cuts.burstMinutes * 60_000)
    if (ok) pairs.push([a, b, s])
  }
  const sim = (a: number, b: number) => (toRow[a] !== undefined && toRow[b] !== undefined ? ix.pair(toRow[a]!, toRow[b]!) : 1)
  return { groups: mergeLookAlikes(items.length, hashGroups, pairs, sim), smart: true }
}

// Kept for the tests and for anyone grouping a plain list of rows.
export { groupPairs }

// ---------- housekeeping ----------

/** Wipe every vector (and, unless told otherwise, the model files) and unload the model. */
export async function deleteAllSmartData(opts: { models?: boolean } = {}) {
  await db.delete(schema.assetEmbeddings)
  invalidateSmartIndex()
  queryCache.clear()
  await releaseSmartEngine()
  if (opts.models !== false) await deleteSmartModels()
}

const ZERO_UUID = '00000000-0000-0000-0000-000000000000'
const live = () => and(eq(schema.assets.status, 'ready'), eq(schema.assets.isLocked, false), eq(schema.assets.isLiveMotion, false), isNull(schema.assets.deletedAt))
const hasVector = sql`exists (select 1 from asset_embeddings e where e.asset_id = ${schema.assets.id} and e.model = ${MODEL_ID})`

/** How much of the library has a vector (admin page, backfill job). */
export async function smartProgress(): Promise<{ done: number; total: number }> {
  const [{ total, done }] = await db.select({
    total: sql<number>`count(*)::int`,
    done: sql<number>`count(*) filter (where ${hasVector})::int`,
  }).from(schema.assets).where(live())
  return { done: Number(done), total: Number(total) }
}

/** Vectors of another model or of items no longer indexed (locked earlier, before this was tracked). */
export async function pruneSmart() {
  await db.delete(schema.assetEmbeddings).where(sql`${schema.assetEmbeddings.model} <> ${MODEL_ID}`)
  invalidateSmartIndex()
}

/**
 * Index the whole library once. Stops as soon as the feature is switched off; finished items keep their
 * vectors, so switching it on again carries on from where it stopped.
 */
export async function backfillSmart(progress: (p: Record<string, unknown>) => Promise<void>) {
  if (!(await smartReady())) { await progress({ stopped: 'Smart search is off' }); return }
  await pruneSmart()
  const base = await smartProgress()
  let done = base.done, n = 0, lastId = ZERO_UUID, failed = 0
  const started = Date.now()
  await progress({ done, total: base.total })
  for (;;) {
    if (!(await smartSettings()).enabled) { await progress({ done, total: base.total, paused: true }); return }
    const batch = await db.select({ id: schema.assets.id }).from(schema.assets)
      .where(and(live(), gt(schema.assets.id, lastId), sql`not ${hasVector}`))
      .orderBy(asc(schema.assets.id)).limit(50)
    if (!batch.length) break
    for (const row of batch) {
      lastId = row.id
      const ok = await embedAsset(row.id).catch((e) => { console.warn(`[smart] ${row.id}:`, e?.message ?? e); return false })
      if (!ok) failed++
      done++; n++
      if (n % 25 === 0) await progress({ done, total: base.total, failed, perSecond: Math.round((n / ((Date.now() - started) / 1000)) * 10) / 10 })
    }
  }
  await progress({ done, total: base.total, failed, finished: true })
}

/** Count of stored vectors (admin page). */
export async function smartVectorCount(): Promise<number> {
  const [{ n }] = await db.select({ n: count() }).from(schema.assetEmbeddings)
  return Number(n)
}
