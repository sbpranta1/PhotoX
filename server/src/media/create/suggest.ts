/**
 * What the Create tab offers without being asked: movie topics (people, places, things Smart search can
 * find) and bursts that would make a good animation. Also picks the best shots for a movie topic.
 */
import { and, desc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm'
import { db, rows, schema } from '../../db'
import { facesReady } from '../faces'
import { hamming } from '../similar'
import { searchSmart, smartReady } from '../smart'

export type ShotItem = { id: string; takenAt: string; phash: string | null; isFavorite?: boolean; pixels?: number }

const time = (s: string) => Date.parse(s.replace(' ', 'T') + (s.length <= 19 ? 'Z' : ''))
const bits = (h: string) => [parseInt(h.slice(0, 8), 16) >>> 0, parseInt(h.slice(8, 16), 16) >>> 0] as const
export function phashDistance(a: string | null, b: string | null): number {
  if (!a || !b || a.length < 16 || b.length < 16) return 64
  const [h1, l1] = bits(a), [h2, l2] = bits(b)
  return hamming(h1, l1, h2, l2)
}

/**
 * Bursts: runs of photos taken at most `gapSeconds` apart that look alike (hash within `maxBits`).
 * Items must be in time order. Runs of `minShots`+ are returned, longest ones trimmed to `maxShots`.
 */
export function findBursts(items: ShotItem[], opts: { gapSeconds?: number; maxBits?: number; minShots?: number; maxShots?: number } = {}): ShotItem[][] {
  const gap = (opts.gapSeconds ?? 3) * 1000, maxBits = opts.maxBits ?? 22, minShots = opts.minShots ?? 3, maxShots = opts.maxShots ?? 20
  const out: ShotItem[][] = []
  let run: ShotItem[] = []
  const flush = () => {
    if (run.length >= minShots) out.push(run.length > maxShots ? evenly(run, maxShots) : run)
    run = []
  }
  for (const it of items) {
    const prev = run[run.length - 1]
    if (prev && time(it.takenAt) - time(prev.takenAt) <= gap && phashDistance(prev.phash, it.phash) <= maxBits) run.push(it)
    else { flush(); run = [it] }
  }
  flush()
  return out
}

/** `n` items spread evenly over the list, first and last included. */
export function evenly<T>(list: T[], n: number): T[] {
  if (list.length <= n) return [...list]
  if (n <= 1) return [list[0]!]
  return Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]!)
}

/**
 * The shots for a movie: one of each group of near-identical photos (the favourite, else the biggest),
 * then favourites first and the rest spread over the whole time span, back in time order.
 */
export function pickBestShots(items: ShotItem[], max: number): ShotItem[] {
  const sorted = [...items].sort((x, y) => x.takenAt.localeCompare(y.takenAt))
  const better = (a: ShotItem, b: ShotItem) => Number(!!a.isFavorite) - Number(!!b.isFavorite) || (a.pixels ?? 0) - (b.pixels ?? 0)
  const kept: ShotItem[] = []
  for (const it of sorted) {
    const last = kept[kept.length - 1]
    if (last && phashDistance(last.phash, it.phash) <= 10 && Math.abs(time(it.takenAt) - time(last.takenAt)) <= 10 * 60_000) {
      if (better(it, last) > 0) kept[kept.length - 1] = it
      continue
    }
    kept.push(it)
  }
  if (kept.length <= max) return kept
  const favs = kept.filter((k) => k.isFavorite).slice(0, Math.floor(max / 2))
  const rest = evenly(kept.filter((k) => !favs.includes(k)), max - favs.length)
  return [...favs, ...rest].sort((x, y) => x.takenAt.localeCompare(y.takenAt))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "March 12, 2026", "Mar 12 – 14, 2026", "March 2026", "Mar – Jun 2026", "2019 – 2026". */
export function dateRange(takenAts: string[]): string | null {
  const d = takenAts.filter(Boolean).map((s) => ({ y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)) - 1, d: Number(s.slice(8, 10)) }))
    .filter((x) => x.y > 0).sort((a, b) => a.y - b.y || a.m - b.m || a.d - b.d)
  if (!d.length) return null
  const a = d[0]!, b = d[d.length - 1]!
  if (a.y !== b.y) return `${a.y} – ${b.y}`
  if (a.m !== b.m) return b.m - a.m >= 11 ? String(a.y) : `${MONTHS[a.m]} – ${MONTHS[b.m]} ${a.y}`
  if (a.d === b.d) return `${LONG[a.m]} ${a.d}, ${a.y}`
  return b.d - a.d <= 6 ? `${MONTHS[a.m]} ${a.d} – ${b.d}, ${a.y}` : `${LONG[a.m]} ${a.y}`
}

// ---------- from the library ----------

export type TopicKind = 'person' | 'place' | 'thing' | 'recent'
export type Topic = { kind: TopicKind; key: string; label: string; count: number; coverId: string }

const a = schema.assets
/** The signed-in person's own photos that can go into a creation. */
const mine = (uid: string) => and(eq(a.ownerId, uid), eq(a.type, 'image'), eq(a.status, 'ready'), isNull(a.deletedAt), eq(a.isLocked, false), eq(a.isLiveMotion, false), isNotNull(a.previewPath))!

export const THING_TOPICS = ['Sunset', 'Beach', 'Mountains', 'Food', 'Cooking', 'Pets', 'Flowers', 'Snow', 'City lights', 'Birthday', 'Hiking', 'Waterfall']
const SMART_MIN = 8

const shotCols = { id: a.id, takenAt: a.takenAt, phash: a.phash, isFavorite: a.isFavorite, width: a.width, height: a.height }
type ShotRow = { id: string; takenAt: string; phash: string | null; isFavorite: boolean; width: number | null; height: number | null }
const toShot = (r: ShotRow): ShotItem => ({ id: r.id, takenAt: r.takenAt, phash: r.phash, isFavorite: r.isFavorite, pixels: (r.width ?? 0) * (r.height ?? 0) })

/** Every photo that belongs to a movie topic. */
export async function topicShots(uid: string, kind: TopicKind, key: string): Promise<ShotItem[]> {
  if (kind === 'person') {
    const list = await db.selectDistinct(shotCols).from(a).innerJoin(schema.faces, eq(schema.faces.assetId, a.id))
      .where(and(mine(uid), eq(schema.faces.personId, key), eq(schema.faces.ownerId, uid)))
    return list.map(toShot)
  }
  if (kind === 'place') return (await db.select(shotCols).from(a).where(and(mine(uid), eq(a.city, key)))).map(toShot)
  if (kind === 'recent') {
    const since = new Date(Date.now() - 31 * 86400_000).toISOString().slice(0, 19).replace('T', ' ')
    return (await db.select(shotCols).from(a).where(and(mine(uid), gte(a.takenAt, since)))).map(toShot)
  }
  const hits = (await searchSmart([uid], key)).slice(0, 400)
  if (!hits.length) return []
  const ids = hits.map((h) => h.id)
  return (await db.select(shotCols).from(a).where(and(mine(uid), sql`${a.id} in ${ids}`))).map(toShot)
}

const topicCache = new Map<string, { at: number; topics: Topic[] }>()

/** Movie ideas for the Create tab, best first: named people, then places, then things, then the last month. */
export async function movieTopics(uid: string): Promise<Topic[]> {
  const hit = topicCache.get(uid)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.topics
  const topics: Topic[] = []
  if (await facesReady()) {
    const people = await rows<{ id: string; name: string; n: number; cover: string }>(sql`
      select p.id, p.name, count(distinct s.id)::int n, (array_agg(s.id order by s.is_favorite desc, s.taken_at desc))[1] cover
      from people p join faces f on f.person_id = p.id join assets s on s.id = f.asset_id
      where p.owner_id = ${uid} and p.name is not null and p.is_hidden = false
        and s.owner_id = ${uid} and s.type = 'image' and s.status = 'ready' and s.deleted_at is null and s.is_locked = false and s.preview_path is not null
      group by p.id, p.name having count(distinct s.id) >= 6 order by n desc limit 6`)
    for (const p of people) topics.push({ kind: 'person', key: p.id, label: p.name, count: Number(p.n), coverId: p.cover })
  }
  const places = await rows<{ city: string; n: number; cover: string }>(sql`
    select city, count(*)::int n, (array_agg(id order by is_favorite desc, taken_at desc))[1] cover from assets
    where owner_id = ${uid} and type = 'image' and status = 'ready' and deleted_at is null and is_locked = false and is_live_motion = false
      and preview_path is not null and city is not null
    group by city having count(*) >= 8 order by n desc limit 6`)
  for (const p of places) topics.push({ kind: 'place', key: p.city, label: p.city, count: Number(p.n), coverId: p.cover })
  if (await smartReady()) {
    for (const t of THING_TOPICS) {
      const shots = await topicShots(uid, 'thing', t).catch(() => [])
      if (shots.length >= SMART_MIN) topics.push({ kind: 'thing', key: t, label: t, count: shots.length, coverId: shots[0]!.id })
    }
  }
  const recent = await topicShots(uid, 'recent', '')
  if (recent.length >= 6) {
    const cover = [...recent].sort((x, y) => Number(!!y.isFavorite) - Number(!!x.isFavorite) || y.takenAt.localeCompare(x.takenAt))[0]!
    topics.push({ kind: 'recent', key: 'recent', label: 'Last month', count: recent.length, coverId: cover.id })
  }
  topicCache.set(uid, { at: Date.now(), topics })
  return topics
}
export const forgetTopics = (uid?: string) => { uid ? topicCache.delete(uid) : topicCache.clear() }

/** Recent bursts (newest first), each in time order. */
export async function recentBursts(uid: string, limit = 12): Promise<ShotItem[][]> {
  const list = await db.select(shotCols).from(a).where(and(mine(uid), isNotNull(a.phash)))
    .orderBy(desc(a.takenAt), desc(a.originalFilename)).limit(6000)
  const items = list.map(toShot).reverse()
  return findBursts(items).reverse().slice(0, limit)
}
