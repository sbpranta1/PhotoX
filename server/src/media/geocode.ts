import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { and, eq, gt, isNotNull, isNull, asc } from 'drizzle-orm'
import { config } from '../config'
import { db, schema } from '../db'
import { getSettings, type Settings } from '../lib/settings'

/**
 * Offline reverse geocoding with GeoNames data (CC BY 4.0). The server downloads one cities file once
 * (~2 to 10 MB), keeps it under the cache folder, and looks places up in memory. No photo location ever
 * leaves the server.
 */
type Dataset = Settings['geocoding']['dataset']
const BASE = process.env.PHOTOX_GEONAMES_URL ?? 'https://download.geonames.org/export/dump'
const dir = () => join(config.cacheDir, 'geonames')

/**
 * GeoNames feature codes worth a place name: towns and cities, seats of
 * government, and the few variants that still describe somewhere people live.
 * Sections of a city (PPLX) are dropped, or the nearest match for a downtown
 * address is a neighbourhood ('Intendente') instead of the city ('Lisbon'),
 * and so are historical, abandoned and destroyed places (PPLH, PPLQ, PPLW,
 * PPLCH) and religious populated places (PPLR).
 */
const KEEP_CODES = new Set(['PPL', 'PPLA', 'PPLA2', 'PPLA3', 'PPLA4', 'PPLC', 'PPLG', 'PPLS', 'PPLF'])

/**
 * Bump whenever parseIndex changes what a lookup returns. The in-memory index
 * is rebuilt and every asset is relabelled once (see relabelDue), so photos
 * keep the names the current rules would give them.
 */
export const PLACE_INDEX_VERSION = 4
const VERSION_KEY = 'geocodingIndex'

export type Place = { city: string; state: string | null; country: string | null; distanceKm: number }

type Index = {
  dataset: Dataset; version: number; names: string[]; admin: (string | null)[]; country: (string | null)[]
  /** Country plus admin1 code ('PT.14'), and the admin2 code ('1106', '' when the dataset has none). */
  a1: string[]; a2: string[]
  /** The GeoNames feature code, interned. */
  code: string[]
  /** 1 for a place others are named after: a capital (PPLC), an admin1 seat (PPLA), or the largest PPLA2 in its admin1. */
  big: Uint8Array
  lat: Float32Array; lon: Float32Array; pop: Float64Array; grid: Map<number, number[]>
}
let index: Index | null = null
let loading: Promise<Index | null> | null = null
export const geoStatus = { downloading: false, error: null as string | null, lastDownloadAt: null as string | null }

const cell = (lat: number, lon: number) => (Math.floor(lat) + 90) * 400 + (Math.floor(lon) + 180)

/** Minimal ZIP reader: returns the named entry (stored or deflated). */
export function unzipEntry(zip: Buffer, name: string): Buffer | null {
  let eocd = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) return null
  const count = zip.readUInt16LE(eocd + 10)
  let p = zip.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) return null
    const method = zip.readUInt16LE(p + 10), csize = zip.readUInt32LE(p + 20)
    const nlen = zip.readUInt16LE(p + 28), xlen = zip.readUInt16LE(p + 30), clen = zip.readUInt16LE(p + 32)
    const local = zip.readUInt32LE(p + 42)
    const entry = zip.toString('utf8', p + 46, p + 46 + nlen)
    if (entry === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + csize)
      return method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : null
    }
    p += 46 + nlen + xlen + clen
  }
  return null
}

async function fetchTo(url: string, file: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(300_000) })
  if (!r.ok) throw new Error(`Download failed (${r.status}) for ${url}`)
  const buf = Buffer.from(await r.arrayBuffer())
  await writeFile(file + '.part', buf)
  await rename(file + '.part', file)
  return buf
}

const exists = (f: string) => stat(f).then((s) => s.size > 0, () => false)
export const hasDataset = (ds: Dataset) => exists(join(dir(), `${ds}.txt`))

/** Download the cities file plus state and country names. */
export async function downloadDataset(ds: Dataset) {
  geoStatus.downloading = true; geoStatus.error = null
  try {
    await mkdir(dir(), { recursive: true })
    // Names first: the cities file is what marks the dataset as present, so it must land last
    // (a photo processed in between would otherwise get no state or country name).
    if (!(await exists(join(dir(), 'admin1CodesASCII.txt')))) await fetchTo(`${BASE}/admin1CodesASCII.txt`, join(dir(), 'admin1CodesASCII.txt'))
    if (!(await exists(join(dir(), 'countryInfo.txt')))) await fetchTo(`${BASE}/countryInfo.txt`, join(dir(), 'countryInfo.txt'))
    const zipFile = join(dir(), `${ds}.zip`)
    const zip = await fetchTo(`${BASE}/${ds}.zip`, zipFile)
    const txt = unzipEntry(zip, `${ds}.txt`)
    if (!txt) throw new Error(`${ds}.zip did not contain ${ds}.txt`)
    const out = join(dir(), `${ds}.txt`)
    await writeFile(out + '.part', txt)
    await rename(out + '.part', out)
    await rm(zipFile, { force: true })
    geoStatus.lastDownloadAt = new Date().toISOString()
    index = null
  } catch (e: any) {
    geoStatus.error = String(e?.message ?? e)
    throw e
  } finally {
    geoStatus.downloading = false
  }
}

const fresh = (ix: Index | null, ds: Dataset) => !!ix && ix.dataset === ds && ix.version === PLACE_INDEX_VERSION

async function load(ds: Dataset): Promise<Index | null> {
  if (fresh(index, ds)) return index
  if (!(await hasDataset(ds))) return null
  const read = (f: string) => readFile(join(dir(), f), 'utf8').catch(() => '')
  index = parseIndex(ds, await readFile(join(dir(), `${ds}.txt`), 'utf8'), await read('admin1CodesASCII.txt'), await read('countryInfo.txt'))
  console.log(`[geocode] loaded ${index.names.length.toLocaleString()} places from ${ds}`)
  return index
}

/** Build the in-memory lookup grid from GeoNames text files. Exported for tests. */
export function parseIndex(ds: Dataset, citiesText: string, admin1Text: string, countryText: string): Index {
  const admin1 = new Map<string, string>(), countries = new Map<string, string>()
  for (const line of admin1Text.split('\n')) {
    const [code, name] = line.split('\t')
    if (code && name) admin1.set(code, name)
  }
  for (const line of countryText.split('\n')) {
    if (line.startsWith('#')) continue
    const f = line.split('\t')
    if (f[0] && f[4]) countries.set(f[0], f[4])
  }
  const lines = citiesText.split('\n')
  const names: string[] = [], admin: (string | null)[] = [], country: (string | null)[] = []
  const a1: string[] = [], a2: string[] = []
  // A dataset has a few thousand distinct region codes across 150k rows, so one string each is plenty.
  const pool = new Map<string, string>()
  const intern = (v: string) => { const h = pool.get(v); if (h !== undefined) return h; pool.set(v, v); return v }
  const code: string[] = []
  const big = new Uint8Array(lines.length)
  // The seat of a region is not always tagged PPLA (Reno, Osaka): the largest PPLA2 in an admin1 is one too.
  const topOfRegion = new Map<string, number>()
  const lat = new Float32Array(lines.length), lon = new Float32Array(lines.length), pop = new Float64Array(lines.length)
  const grid = new Map<number, number[]>()
  let n = 0
  for (const line of lines) {
    const f = line.split('\t')
    if (f.length < 11) continue
    if (!KEEP_CODES.has(f[7]!)) continue
    const la = Number(f[4]), lo = Number(f[5])
    if (!Number.isFinite(la) || !Number.isFinite(lo)) continue
    names.push(f[1]!); admin.push(admin1.get(`${f[8]}.${f[10]}`) ?? null); country.push(countries.get(f[8]!) ?? f[8] ?? null)
    const region = intern(`${f[8] ?? ''}.${f[10] ?? ''}`)
    a1.push(region); a2.push(intern(f[11] ?? '')); code.push(intern(f[7]!))
    big[n] = f[7] === 'PPLC' || f[7] === 'PPLA' ? 1 : 0
    lat[n] = la; lon[n] = lo; pop[n] = Number(f[14]) || 0
    const top = topOfRegion.get(region)
    if (top === undefined || pop[n]! > pop[top]!) topOfRegion.set(region, n)
    const k = cell(la, lo)
    const list = grid.get(k); if (list) list.push(n); else grid.set(k, [n])
    n++
  }
  for (const i of topOfRegion.values()) if (code[i] === 'PPLA2') big[i] = 1
  return { dataset: ds, version: PLACE_INDEX_VERSION, names, admin, country, a1, a2, code, big: big.subarray(0, n), lat: lat.subarray(0, n), lon: lon.subarray(0, n), pop: pop.subarray(0, n), grid }
}

export async function getIndex(): Promise<Index | null> {
  const { geocoding } = await getSettings()
  if (!geocoding.enabled) return null
  if (fresh(index, geocoding.dataset)) return index
  loading ??= load(geocoding.dataset).finally(() => { loading = null })
  return loading
}

export const placeCount = () => index?.names.length ?? 0

function distKm(la1: number, lo1: number, la2: number, lo2: number) {
  const r = Math.PI / 180
  const dLa = (la2 - la1) * r, dLo = (lo2 - lo1) * r
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dLo / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

/**
 * A district that GeoNames lists as a town of its own wins the population
 * weighting whenever you stand in it, because its distance is near zero. A
 * place within MERGE_KM that carries the same region codes (same admin1, and
 * same admin2 when the dataset gives both of them one) takes its place when any
 * of three things holds:
 *
 *  - it is a plain PPL under MERGE_MAX_POP and the other place is at least
 *    MERGE_RATIO times its size and at least MERGE_MIN_POP ('Areeiro' with
 *    21,160 people inside Lisbon);
 *  - the other place is one others are named after - a capital, an admin1 seat,
 *    or the largest PPLA2 of its admin1 - and is at least MERGE_SEAT_RATIO
 *    times its size. A ward of a capital is a city in its own right ('Nakano',
 *    344,880 people), so against a seat only relative size can decide;
 *  - GeoNames numbered it after that place ('Paris 18 Buttes-Montmartre').
 *
 * The region codes are what keeps real neighbours apart: Sintra is its own
 * municipality (PT.14.1111) and stays Sintra, Saint-Denis is in 93 rather than
 * Paris's 75, and Kawasaki is in JP.19 rather than Tokyo's JP.40.
 */
export const MERGE_MAX_POP = 100_000
export const MERGE_MIN_POP = 100_000
export const MERGE_RATIO = 10
export const MERGE_SEAT_RATIO = 5
export const MERGE_KM = 15

/** 'Paris 18 Buttes-Montmartre', 'Paris-18': the shape GeoNames numbers arrondissements with. */
const NUMBERED = /^(.+?)[ -]\d{1,2}(?:\D|$)/

/** Same admin1, and same admin2 when the dataset gives both of them one. */
const sameRegion = (ix: Index, i: number, j: number) =>
  ix.a1[i] === ix.a1[j] && (!ix.a2[i] || !ix.a2[j] || ix.a2[i] === ix.a2[j])

/** The place that `best` is really part of, or -1. */
function swallowedBy(ix: Index, best: number, la: number, lo: number): number {
  if (ix.big[best]) return -1
  const pop = ix.pop[best] ?? 0
  const stem = NUMBERED.exec(ix.names[best]!)?.[1]
  const plain = ix.code[best] === 'PPL' && pop < MERGE_MAX_POP ? Math.max(pop * MERGE_RATIO, MERGE_MIN_POP) : Infinity
  const seat = pop * MERGE_SEAT_RATIO
  let found = -1, foundPop = -1
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const lonCell = ((Math.floor(lo) + dx + 180 + 360) % 360) - 180
    for (const j of ix.grid.get(cell(la + dy, lonCell)) ?? []) {
      if (j === best) continue
      const p = ix.pop[j] ?? 0
      if (p <= foundPop || !sameRegion(ix, best, j)) continue
      const qualifies = (stem !== undefined && ix.names[j] === stem && p > pop) || p >= plain || (!!ix.big[j] && p >= seat)
      if (!qualifies || distKm(la, lo, ix.lat[j]!, ix.lon[j]!) > MERGE_KM) continue
      found = j; foundPop = p
    }
  }
  return found
}

/**
 * Population-weighted nearest place within ~80 km, or null (open sea, remote
 * areas). GeoNames tags many neighbourhoods as ordinary towns, so plain
 * "nearest" names a photo taken downtown after the parish it stands in
 * ('Graça' instead of 'Lisbon'). Dividing by log10(population) lets a much
 * bigger place a kilometre away win, while a village next to a city keeps its
 * own name because its own distance is near zero; swallowedBy then puts the
 * city back for the districts that still slip through.
 */
export function lookup(ix: Index, la: number, lo: number): Place | null {
  let best = -1, bestScore = Infinity, bestD = Infinity
  for (let ring = 1; ring <= 2 && best < 0; ring++) {
    for (let dy = -ring; dy <= ring; dy++) for (let dx = -ring; dx <= ring; dx++) {
      const lonCell = ((Math.floor(lo) + dx + 180 + 360) % 360) - 180
      const list = ix.grid.get(cell(la + dy, lonCell))
      if (!list) continue
      for (const i of list) {
        const d = distKm(la, lo, ix.lat[i]!, ix.lon[i]!)
        // The 0.3 km floor keeps a place you stand in from scoring a perfect 0.
        const score = (d + 0.3) / Math.log10((ix.pop[i] ?? 0) + 10)
        if (score < bestScore) { bestScore = score; bestD = d; best = i }
      }
    }
  }
  if (best < 0 || bestD > 80) return null
  const big = swallowedBy(ix, best, la, lo)
  if (big >= 0) { best = big; bestD = distKm(la, lo, ix.lat[big]!, ix.lon[big]!) }
  return { city: ix.names[best]!, state: ix.admin[best] ?? null, country: ix.country[best] ?? null, distanceKm: Math.round(bestD * 10) / 10 }
}

export async function reverseGeocode(la: number, lo: number): Promise<Place | null> {
  const ix = await getIndex()
  return ix ? lookup(ix, la, lo) : null
}

/** Fill city/state/country for one asset if it has GPS and we have data. */
export async function geocodeAsset(a: { id: string; latitude: number | null; longitude: number | null }) {
  if (a.latitude == null || a.longitude == null) return
  const p = await reverseGeocode(a.latitude, a.longitude)
  if (p) await db.update(schema.assets).set({ city: p.city, state: p.state, country: p.country }).where(eq(schema.assets.id, a.id))
}

/**
 * The index version the stored place names came from. Kept in the settings
 * table under a key the admin UI does not know, so it is server bookkeeping
 * rather than a setting anyone can change.
 */
export async function placeLabelVersion(): Promise<number> {
  const [row] = await db.select({ value: schema.settings.value }).from(schema.settings).where(eq(schema.settings.key, VERSION_KEY))
  const v = (row?.value as { version?: unknown } | undefined)?.version
  return typeof v === 'number' ? v : 0
}

async function setPlaceLabelVersion(v: number) {
  await db.insert(schema.settings).values({ key: VERSION_KEY, value: { version: v } })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value: { version: v }, updatedAt: new Date() } })
}

/** True when photos still carry names from an older set of parsing rules. */
export const relabelDue = async () => (await placeLabelVersion()) < PLACE_INDEX_VERSION

/** Geocode every asset with GPS but no place yet (or all of them, after switching dataset). */
export async function backfillPlaces(all: boolean, progress?: (p: Record<string, unknown>) => Promise<void>) {
  const ix = await getIndex()
  if (!ix) return 0
  let lastId = '00000000-0000-0000-0000-000000000000', done = 0
  const a = schema.assets
  for (;;) {
    const batch = await db.select({ id: a.id, latitude: a.latitude, longitude: a.longitude }).from(a)
      .where(and(isNotNull(a.latitude), all ? undefined : isNull(a.city), gt(a.id, lastId))).orderBy(asc(a.id)).limit(500)
    if (!batch.length) break
    for (const r of batch) {
      lastId = r.id
      const p = lookup(ix, r.latitude!, r.longitude!)
      await db.update(a).set({ city: p?.city ?? null, state: p?.state ?? null, country: p?.country ?? null }).where(eq(a.id, r.id))
      done++
    }
    await progress?.({ done })
  }
  // A full pass leaves every photo labelled by the current rules.
  if (all) await setPlaceLabelVersion(PLACE_INDEX_VERSION)
  return done
}
