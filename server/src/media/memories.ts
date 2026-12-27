/**
 * The memories feed: the cards above the timeline. Selection is pure and uses
 * photo metadata only - dates, places, favorites, media type and look-alike
 * groups from dHash. No content analysis of any kind.
 *
 * Picks are deterministic per (library, date): the same cards all day, a new
 * mix tomorrow, seeded from md5 of the date like /memories/rediscover.
 */
import { createHash } from 'node:crypto'
import { spread, type FoundTrip } from './trips'

export type MemoryKind = 'onthisday' | 'trip' | 'year' | 'season' | 'spotlight' | 'place' | 'videos' | 'favorites'

/** One candidate photo. `takenAt` is local wall-clock time ('YYYY-MM-DD HH:MM:SS' or ISO). */
export type FeedPhoto = {
  id: string
  takenAt: string
  type: 'image' | 'video'
  isFavorite: boolean
  city: string | null
  country: string | null
}

export type MemoryCard = {
  id: string
  kind: MemoryKind
  title: string
  subtitle: string
  coverId: string
  /** Hex colour for the card's decorative shape. */
  accent: string
  itemIds: string[]
}

export type FeedOptions = {
  /** The user's local date, 'YYYY-MM-DD'. */
  date: string
  trips?: FoundTrip[]
  /** Look-alike groups as asset ids (media/similar.ts over dHashes). */
  similarGroups?: string[][]
  /** Home latitude from findTrips; south of the equator flips the seasons. */
  homeLat?: number | null
  maxCards?: number
  minItems?: number
  maxItems?: number
}

const MIN_ITEMS = 4
const MAX_ITEMS = 40
const MAX_CARDS = 10
/** How many days either side of the anniversary count as "on this day". */
const ANNIVERSARY_DAYS = 3

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ACCENTS = ['#06b6d4', '#6366f1', '#f43f5e', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899', '#0ea5e9']

const yearOf = (t: string) => Number(t.slice(0, 4))
const monthOf = (t: string) => Number(t.slice(5, 7))
const dayOf = (t: string) => Number(t.slice(8, 10))
const monthKey = (t: string) => t.slice(0, 7)
const dateKey = (t: string) => t.slice(0, 10)
const byTime = (a: FeedPhoto, b: FeedPhoto) => a.takenAt.localeCompare(b.takenAt) || a.id.localeCompare(b.id)
const dayNumber = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m - 1, d) / 86_400_000)

/** A stable 32-bit seed for a string, so a date always picks the same cards. */
export const seedOf = (s: string) => parseInt(createHash('md5').update(s).digest('hex').slice(0, 8), 16) >>> 0

/** mulberry32: small, fast and identical across runs. */
function rng(seed: number): () => number {
  let x = seed >>> 0
  return () => {
    x = (x + 0x6d2b79f5) >>> 0
    let t = Math.imul(x ^ (x >>> 15), 1 | x)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(list: T[], rand: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/** The season a month falls in, named by the year its first month belongs to. */
export function seasonOf(year: number, month: number, southern = false): { name: string; year: number; startMonth: number } {
  const north = ['Winter', 'Winter', 'Spring', 'Spring', 'Spring', 'Summer', 'Summer', 'Summer', 'Autumn', 'Autumn', 'Autumn', 'Winter']
  const south = ['Summer', 'Summer', 'Autumn', 'Autumn', 'Autumn', 'Winter', 'Winter', 'Winter', 'Spring', 'Spring', 'Spring', 'Summer']
  const name = (southern ? south : north)[month - 1]!
  // December starts the season that runs into the new year, so Jan and Feb
  // belong to the season named after the previous year.
  const y = month <= 2 ? year - 1 : year
  return { name, year: y, startMonth: seasonStartMonth(name, southern) }
}

/** The month a season opens with (December for the one spanning new year). */
export function seasonStartMonth(name: string, southern = false): number {
  const starts = southern ? { Summer: 12, Autumn: 3, Winter: 6, Spring: 9 } : { Winter: 12, Spring: 3, Summer: 6, Autumn: 9 }
  return starts[name as keyof typeof starts] ?? 1
}

export const seasonLabel = (s: { name: string; year: number }) => `${s.name} ${s.year}`

const seasonRange = (s: { year: number; startMonth: number }) =>
  s.startMonth === 12 ? `Dec ${s.year} - Feb ${s.year + 1}` : `${MONTHS[s.startMonth - 1]} - ${MONTHS[s.startMonth + 1]} ${s.year}`

const prettyDate = (t: string) => `${MONTHS[monthOf(t) - 1]} ${dayOf(t)}, ${yearOf(t)}`

function groupBy<T>(list: T[], key: (x: T) => string | null): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const x of list) {
    const k = key(x)
    if (k == null) continue
    const got = m.get(k)
    if (got) got.push(x)
    else m.set(k, [x])
  }
  return m
}

/** Up to `max` photos in time order: favourites first, the rest spread evenly. */
export function pickItems(list: FeedPhoto[], max: number): FeedPhoto[] {
  const all = [...list].sort(byTime)
  if (all.length <= max) return all
  const favs = spread(all.filter((p) => p.isFavorite), Math.ceil(max / 2))
  const taken = new Set(favs.map((p) => p.id))
  const rest = spread(all.filter((p) => !taken.has(p.id)), max - favs.length)
  return [...favs, ...rest].sort(byTime)
}

/**
 * A best-of selection spread across groups (months of a year, years of a
 * place): favourites first inside each group, then round-robin between them.
 */
function bestOfSpread(list: FeedPhoto[], key: (p: FeedPhoto) => string, max: number): FeedPhoto[] {
  const groups = [...groupBy(list, key).entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, items]) => items.sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || byTime(a, b)))
  const out: FeedPhoto[] = []
  for (let round = 0; out.length < max; round++) {
    let moved = false
    for (const g of groups) {
      if (round >= g.length) continue
      moved = true
      out.push(g[round]!)
      if (out.length >= max) break
    }
    if (!moved) break
  }
  return out.sort(byTime)
}

export function buildMemoryFeed(photos: FeedPhoto[], opts: FeedOptions): MemoryCard[] {
  const { date } = opts
  const minItems = opts.minItems ?? MIN_ITEMS
  const maxItems = opts.maxItems ?? MAX_ITEMS
  const maxCards = opts.maxCards ?? MAX_CARDS
  const southern = (opts.homeLat ?? 0) < 0
  const today = { y: yearOf(date), m: monthOf(date), d: dayOf(date) }
  const all = photos.filter((p) => p.takenAt && p.takenAt.length >= 10 && yearOf(p.takenAt) > 1900)

  const cards: Record<MemoryKind, MemoryCard[]> = { onthisday: [], trip: [], year: [], season: [], spotlight: [], place: [], videos: [], favorites: [] }
  const add = (kind: MemoryKind, key: string, title: string, subtitle: string, items: FeedPhoto[], picked?: FeedPhoto[]) => {
    if (items.length < minItems) return
    const list = (picked ?? pickItems(items, maxItems)).slice(0, maxItems)
    const id = `${kind}:${key}`
    const cover = list.find((p) => p.type === 'image') ?? list[0]!
    cards[kind].push({ id, kind, title, subtitle, coverId: cover.id, accent: ACCENTS[seedOf(`${date}:${id}`) % ACCENTS.length]!, itemIds: list.map((p) => p.id) })
  }

  // --- On this day: one card per earlier year around today's month and day.
  const anniversaryDay = today.m === 2 && today.d === 29 ? 28 : today.d
  const near = all.filter((p) => {
    const y = yearOf(p.takenAt)
    if (y >= today.y) return false
    const n = dayNumber(y, monthOf(p.takenAt), dayOf(p.takenAt))
    return [y - 1, y, y + 1].some((yy) => Math.abs(n - dayNumber(yy, today.m, anniversaryDay)) <= ANNIVERSARY_DAYS)
  })
  for (const [y, items] of [...groupBy(near, (p) => String(yearOf(p.takenAt)))].sort((a, b) => b[0].localeCompare(a[0]))) {
    const ago = today.y - Number(y)
    add('onthisday', y, ago === 1 ? '1 year ago' : `${ago} years ago`, prettyDate(items.sort(byTime)[0]!.takenAt), items)
  }

  // --- Trips: already found from photo locations.
  const byId = new Map(all.map((p) => [p.id, p]))
  for (const t of (opts.trips ?? []).slice(0, 6)) {
    const items = t.itemIds.map((id) => byId.get(id)).filter((p): p is FeedPhoto => !!p)
    // With no place name the length is the next best handle on the trip.
    const title = t.place ? `Trip to ${t.place}` : t.days > 1 ? `${t.days}-day trip` : 'Day trip'
    add('trip', t.key, title, `${MONTHS[monthOf(t.startDate) - 1]} ${yearOf(t.startDate)}`, items)
  }

  // --- Year in review: the year that just closed in Dec/Jan, else a past one.
  const byYear = groupBy(all, (p) => String(yearOf(p.takenAt)))
  const pastYears = [...byYear.keys()].map(Number).filter((y) => y < today.y).sort((a, b) => b - a)
  const closing = today.m === 12 ? today.y : today.m === 1 ? today.y - 1 : null
  const reviewYear = closing != null && (byYear.get(String(closing))?.length ?? 0) >= minItems
    ? closing
    : pastYears.length
      ? pastYears[seedOf(`${date}:year`) % pastYears.length]!
      : null
  if (reviewYear != null) {
    const items = byYear.get(String(reviewYear)) ?? []
    add('year', String(reviewYear), String(reviewYear), 'Year in review', items, bestOfSpread(items, (p) => monthKey(p.takenAt), maxItems))
  }

  // --- Season: a past season, preferring the one we are in now.
  const nowSeason = seasonOf(today.y, today.m, southern)
  const seasons = groupBy(all, (p) => {
    const s = seasonOf(yearOf(p.takenAt), monthOf(p.takenAt), southern)
    return s.name === nowSeason.name && s.year === nowSeason.year ? null : `${s.name}|${s.year}`
  })
  const seasonKeys = [...seasons.keys()].filter((k) => (seasons.get(k)?.length ?? 0) >= minItems).sort()
  const sameSeason = seasonKeys.filter((k) => k.startsWith(`${nowSeason.name}|`))
  const pool = sameSeason.length ? sameSeason : seasonKeys
  if (pool.length) {
    const key = pool[seedOf(`${date}:season`) % pool.length]!
    const [name, y] = key.split('|') as [string, string]
    const s = { name, year: Number(y), startMonth: seasonStartMonth(name, southern) }
    add('season', `${name.toLowerCase()}-${y}`, seasonLabel(s), seasonRange(s), seasons.get(key)!)
  }

  // --- Spotlight: bursts, i.e. look-alike groups taken on one day.
  const burstDays = new Map<string, Set<string>>()
  for (const g of opts.similarGroups ?? []) {
    const members = g.map((id) => byId.get(id)).filter((p): p is FeedPhoto => !!p)
    for (const [day, sameDay] of groupBy(members, (p) => dateKey(p.takenAt))) {
      if (sameDay.length < 3) continue
      const set = burstDays.get(day) ?? new Set<string>()
      for (const p of sameDay) set.add(p.id)
      burstDays.set(day, set)
    }
  }
  const burstKeys = [...burstDays.keys()].filter((d) => burstDays.get(d)!.size >= minItems).sort()
  if (burstKeys.length) {
    const day = burstKeys[seedOf(`${date}:spotlight`) % burstKeys.length]!
    add('spotlight', day, 'Spotlight', 'Similar shots', [...burstDays.get(day)!].map((id) => byId.get(id)!))
  }

  // --- Same place, different years.
  const places = groupBy(all, (p) => p.city)
  for (const [city, items] of [...places].sort((a, b) => b[1].length - a[1].length).slice(0, 6)) {
    const years = new Set(items.map((p) => yearOf(p.takenAt)))
    if (years.size < 3) continue
    add('place', city, city, 'Same place, different years', items, bestOfSpread(items, (p) => String(yearOf(p.takenAt)), maxItems))
  }

  // --- Videos and favorites from an earlier year.
  for (const y of pastYears.slice(0, 4)) {
    const items = byYear.get(String(y)) ?? []
    const videos = items.filter((p) => p.type === 'video')
    if (videos.length >= minItems) add('videos', String(y), `Your videos from ${y}`, `${videos.length} video${videos.length === 1 ? '' : 's'}`, videos)
    const favs = items.filter((p) => p.isFavorite)
    if (favs.length >= minItems) add('favorites', String(y), `Favorites from ${y}`, `${favs.length} photo${favs.length === 1 ? '' : 's'}`, favs)
  }

  // --- Mix: on this day and trips lead, then one card per kind in a
  // seeded order, so a big trip library never fills the whole feed.
  const rand = rng(seedOf(`${date}:feed`))
  const queues = shuffled<MemoryKind>(['year', 'season', 'spotlight', 'place', 'videos', 'favorites'], rand).map((k) => shuffled(cards[k], rand))
  const onthisday = [...cards.onthisday]
  const trips = shuffled(cards.trip, rand)
  const picked: MemoryCard[] = [...onthisday.splice(0, 3), ...trips.splice(0, 2)]
  const rest = [...queues, onthisday, trips]
  while (picked.length < maxCards && rest.some((q) => q.length)) {
    for (const q of rest) {
      if (picked.length >= maxCards) break
      const c = q.shift()
      if (c) picked.push(c)
    }
  }
  return picked.slice(0, maxCards)
}
