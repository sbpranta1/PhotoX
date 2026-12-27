/**
 * Auto-detected trips: runs of days with photos taken far from "home".
 * Home = the ~25 km grid cell where photos were taken on the most distinct days.
 */
export type TripPhoto = {
  id: string; takenAt: string; lat: number; lon: number; city: string | null; country: string | null; isFavorite: boolean
} & Record<string, unknown>

export type FoundTrip = {
  key: string; title: string; place: string | null; country: string | null
  startDate: string; endDate: string; days: number; count: number; distanceKm: number; itemIds: string[]
}

const R = 6371
export function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180
  const dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

const dayOf = (t: string) => t.slice(0, 10)
const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400_000)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function mostCommon(values: (string | null)[]): { value: string | null; share: number } {
  const m = new Map<string, number>()
  let n = 0
  for (const v of values) if (v) { m.set(v, (m.get(v) ?? 0) + 1); n++ }
  let best: string | null = null, bc = 0
  for (const [k, c] of m) if (c > bc) { best = k; bc = c }
  return { value: best, share: n ? bc / values.length : 0 }
}

/** Up to `max` items taken evenly across `list` (keeps the original order). */
export function spread<T>(list: T[], max: number): T[] {
  if (list.length <= max) return list
  const out: T[] = []
  for (let i = 0; i < max; i++) out.push(list[Math.floor((i * list.length) / max)])
  return out
}

/** `photos` must be sorted by takenAt ascending. */
export function findTrips(photos: TripPhoto[], opts: { minKm?: number; maxGapDays?: number } = {}) {
  const minKm = opts.minKm ?? 100, maxGap = opts.maxGapDays ?? 2
  if (photos.length < 5) return { home: null, trips: [] as FoundTrip[] }

  // Home: grid cell (0.25 degrees) with the most distinct photo days.
  const cellDays = new Map<string, { days: Set<string>; lat: number; lon: number; n: number; places: (string | null)[] }>()
  for (const p of photos) {
    const k = `${Math.round(p.lat * 4)}:${Math.round(p.lon * 4)}`
    const c = cellDays.get(k) ?? { days: new Set(), lat: 0, lon: 0, n: 0, places: [] }
    c.days.add(dayOf(p.takenAt)); c.lat += p.lat; c.lon += p.lon; c.n++; c.places.push(p.city)
    cellDays.set(k, c)
  }
  let homeCell = [...cellDays.values()][0]
  for (const c of cellDays.values()) if (c.days.size > homeCell.days.size || (c.days.size === homeCell.days.size && c.n > homeCell.n)) homeCell = c
  const home = { lat: homeCell.lat / homeCell.n, lon: homeCell.lon / homeCell.n, place: mostCommon(homeCell.places).value }

  // A day counts as "away" when most of its located photos are far from home.
  const byDay = new Map<string, TripPhoto[]>()
  for (const p of photos) byDay.set(dayOf(p.takenAt), [...(byDay.get(dayOf(p.takenAt)) ?? []), p])
  const dayList = [...byDay.keys()].sort()
  const away = new Map<string, { far: TripPhoto[]; km: number }>()
  const homeDays = new Set<number>()
  for (const d of dayList) {
    const list = byDay.get(d)!
    const dist = list.map((p) => haversineKm(home.lat, home.lon, p.lat, p.lon))
    const far = list.filter((_, i) => dist[i] >= minKm)
    if (far.length * 2 > list.length) away.set(d, { far, km: Math.max(...dist) })
    else homeDays.add(dayNum(d))
  }

  // Join away days into trips: a gap of up to `maxGap` days without photos is fine, a home day ends the trip.
  const runs: string[][] = []
  for (const d of [...away.keys()].sort()) {
    const last = runs[runs.length - 1]
    const prev = last?.[last.length - 1]
    if (prev) {
      const a = dayNum(prev), b = dayNum(d)
      let homeBetween = false
      for (let x = a + 1; x < b; x++) if (homeDays.has(x)) { homeBetween = true; break }
      if (b - a - 1 <= maxGap && !homeBetween) { last.push(d); continue }
    }
    runs.push([d])
  }

  const trips: FoundTrip[] = []
  for (const run of runs) {
    const items = run.flatMap((d) => away.get(d)!.far)
    const startDate = run[0], endDate = run[run.length - 1]
    const days = dayNum(endDate) - dayNum(startDate) + 1
    if (items.length < 6 || (days < 2 && items.length < 15)) continue
    const city = mostCommon(items.map((p) => p.city)), country = mostCommon(items.map((p) => p.country))
    const place = city.value && city.share >= 0.5 ? city.value : country.value ?? city.value
    const [y, m] = startDate.split('-')
    const when = `${MONTHS[Number(m) - 1]} ${y}`
    const title = place ? `Trip to ${place}, ${when}` : `Trip, ${when}`
    // Up to 60 photos: favourites first (max 20), the rest spread evenly over the trip; shown in time order.
    const favs = spread(items.filter((p) => p.isFavorite), 20)
    const picked = new Set([...favs, ...spread(items.filter((p) => !p.isFavorite), 60 - favs.length)].map((p) => p.id))
    trips.push({
      key: `${startDate}_${endDate}`, title, place, country: country.value, startDate, endDate, days, count: items.length,
      distanceKm: Math.round(Math.max(...run.map((d) => away.get(d)!.km))),
      itemIds: items.filter((p) => picked.has(p.id)).map((p) => p.id),
    })
  }
  trips.reverse()
  return { home, trips }
}
