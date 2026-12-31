import { createRoute, z } from '@hono/zod-openapi'
import { and, desc, eq, gte, ilike, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { db, rows, schema } from '../db'
import { currentUser, requireUser } from '../lib/auth'
import { sha256 } from '../lib/crypto'
import { router } from '../lib/router'
import { getSettings } from '../lib/settings'
import { body, errors, isoLocal, json, OkSchema, secured } from './schemas'
import { TimelineAsset, timelineCols, toTimeline, WhoParam } from './timeline'
import { groupSimilar } from '../media/similar'
import { librarySql, scopeOf } from '../lib/access'
import { findTrips, type TripPhoto } from '../media/trips'
import { buildMemoryFeed, type FeedPhoto } from '../media/memories'
import { facesReady } from '../media/faces'
import { lookAlikeGroups, searchSmart } from '../media/smart'
import { peopleMatching, peopleSuggestions, personFilterSql } from './people'

export const searchRoutes = router()
for (const p of ['/search', '/search/*', '/map/*', '/memories', '/memories/*', '/duplicates', '/duplicates/*']) searchRoutes.use(p, requireUser)

const a = schema.assets
const esc = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m)
// A date the calendar really has: the regex alone lets 2026-02-30 through to
// Postgres, where make_date() fails the whole request with a 500.
const isCalendarDate = (s: string) => {
  const t = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s
}
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, { message: 'Not a date on the calendar' })

// ---------- Search ----------

const SearchQuery = z.object({
  q: z.string().max(200).optional().openapi({ description: "Words to find in file name, caption, camera, lens, place or a person's name. A 4-digit number also matches the year. With Smart search on, also what is in the picture (\"beach\", \"food\", \"screenshot\")." }),
  dateFrom: day.optional(), dateTo: day.optional().openapi({ description: 'Inclusive' }),
  type: z.enum(['image', 'video']).optional(),
  camera: z.string().max(200).optional().openapi({ description: 'Exact camera model' }),
  city: z.string().max(200).optional(), country: z.string().max(200).optional(),
  person: z.string().uuid().optional().openapi({ description: 'Only photos one of your People is in' }),
  favorite: z.enum(['true', 'false']).optional(), hasLocation: z.enum(['true', 'false']).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
  who: WhoParam,
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  cursor: z.coerce.number().int().min(0).default(0).openapi({ description: 'Offset returned as nextCursor by the previous page' }),
})

searchRoutes.openapi(createRoute({
  method: 'get', path: '/search', tags: ['Search'], security: secured, summary: 'Search your library (and your Duo partner\'s shared photos)',
  request: { query: SearchQuery },
  responses: { 200: json(z.object({
    items: z.array(TimelineAsset), total: z.number(), nextCursor: z.number().nullable(),
    smart: z.boolean().openapi({ description: 'Photos were also matched by what is in them (Smart search)' }),
  }).openapi('SearchResult')), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const s = await scopeOf(c)
  const conds: (SQL | undefined)[] = [librarySql(s, q.who, q.includeArchived === 'true')]
  const faces = await facesReady()
  const wordConds: (SQL | undefined)[] = []
  for (const word of (q.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    const like = `%${esc(word)}%`
    // A word that is somebody's name finds their photos too.
    const named = faces ? await peopleMatching(s.uid, word) : []
    const anyField = or(
      ilike(a.originalFilename, like), ilike(a.description, like), ilike(a.cameraMake, like), ilike(a.cameraModel, like),
      ilike(a.lensModel, like), ilike(a.city, like), ilike(a.state, like), ilike(a.country, like),
      /^\d{4}$/.test(word) ? sql`extract(year from ${a.takenAt}) = ${Number(word)}` : undefined,
      ...named.map((id) => personFilterSql(id)),
    )
    wordConds.push(anyField)
  }
  // Smart search: the whole phrase against what is in each picture. A photo matches by its words (all of
  // them, as before) or by its content; word matches are listed first, then content matches best first.
  const text = and(...wordConds)
  const content = q.q?.trim() ? await searchSmart([s.uid, ...(s.partner ? [s.partner.id] : [])], q.q) : []
  const ranked = content.length ? sql`${`{${content.map((h) => h.id).join(',')}}`}::uuid[]` : null
  if (ranked && text) conds.push(or(text, sql`${a.id} = any(${ranked})`))
  else if (ranked) conds.push(sql`${a.id} = any(${ranked})`)
  else if (text) conds.push(text)
  if (q.dateFrom) conds.push(gte(a.takenAt, `${q.dateFrom} 00:00:00`))
  if (q.dateTo) conds.push(lt(a.takenAt, sql`(${q.dateTo}::date + 1)::timestamp`))
  if (q.type) conds.push(eq(a.type, q.type))
  if (q.camera) conds.push(eq(a.cameraModel, q.camera))
  if (q.city) conds.push(eq(a.city, q.city))
  if (q.country) conds.push(eq(a.country, q.country))
  if (q.favorite) conds.push(eq(a.isFavorite, q.favorite === 'true'))
  if (q.hasLocation) conds.push(q.hasLocation === 'true' ? isNotNull(a.latitude) : isNull(a.latitude))
  // A person's faces only ever sit on their owner's own photos, so this cannot reach a partner's library.
  if (q.person) conds.push(faces ? personFilterSql(q.person) : sql`false`)
  const where = and(...conds)
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(a).where(where)
  const order = ranked
    ? [...(text ? [sql`case when ${text} then 0 else 1 end`] : []), sql`array_position(${ranked}, ${a.id}) nulls last`, desc(a.takenAt), desc(a.id)]
    : [desc(a.takenAt), desc(a.id)]
  const list = await db.select(timelineCols).from(a).where(where).orderBy(...order).limit(q.limit).offset(q.cursor)
  const next = q.cursor + list.length
  return c.json({ items: list.map((r) => toTimeline(r, s.uid)), total: n, nextCursor: next < n ? next : null, smart: content.length > 0 }, 200)
})

const Count = z.object({ value: z.string(), label: z.string(), count: z.number() })
searchRoutes.openapi(createRoute({
  method: 'get', path: '/search/suggestions', tags: ['Search'], security: secured, summary: 'Cameras, places and years in your library (for filters)',
  responses: { 200: json(z.object({
    cameras: z.array(Count), cities: z.array(Count.extend({ country: z.string().nullable() })), countries: z.array(Count), years: z.array(Count),
    people: z.array(Count.extend({ coverFaceId: z.string().nullable() })).openapi({ description: 'Named people; empty while face grouping is off' }),
  }).openapi('SearchSuggestions')), ...errors },
}), async (c) => {
  const base = librarySql(await scopeOf(c), 'all', true)
  const [cams, cities, countries, years] = await Promise.all([
    rows<any>(sql`select camera_model v, max(camera_make) make, count(*)::int n from assets where ${base} and camera_model is not null group by 1 order by 3 desc limit 50`),
    rows<any>(sql`select city v, max(state) st, max(country) co, count(*)::int n from assets where ${base} and city is not null group by 1 order by 4 desc limit 100`),
    rows<any>(sql`select country v, count(*)::int n from assets where ${base} and country is not null group by 1 order by 2 desc`),
    rows<any>(sql`select extract(year from taken_at)::int::text v, count(*)::int n from assets where ${base} group by 1 order by 1 desc`),
  ])
  const people = (await facesReady()) ? await peopleSuggestions(currentUser(c).id) : []
  const camLabel = (m: string | null, v: string) => (m && !v.toLowerCase().startsWith(m.toLowerCase().split(' ')[0]) ? `${m} ${v}` : v)
  return c.json({
    cameras: cams.map((r) => ({ value: r.v, label: camLabel(r.make, r.v), count: r.n })),
    cities: cities.map((r) => ({ value: r.v, label: [r.v, r.st, r.co].filter(Boolean).join(', '), country: r.co ?? null, count: r.n })),
    countries: countries.map((r) => ({ value: r.v, label: r.v, count: r.n })),
    years: years.map((r) => ({ value: r.v, label: r.v, count: r.n })),
    people,
  }, 200)
})

// ---------- Map ----------

const MapConfig = z.object({
  enabled: z.boolean(),
  provider: z.enum(['osm', 'google']),
  tileUrl: z.string().openapi({ description: 'XYZ tile URL for the osm provider' }),
  attribution: z.string(),
  google: z.object({
    apiKey: z.string(),
    mapId: z.string(),
    mapType: z.enum(['roadmap', 'satellite', 'hybrid', 'terrain']),
  }).nullable().openapi({ description: 'Only set when provider is google' }),
}).openapi('MapConfig')

searchRoutes.openapi(createRoute({
  method: 'get', path: '/map/config', tags: ['Map'], security: secured, summary: 'Map provider setup for the Map page (signed-in users only, because it carries the Google browser key)',
  responses: { 200: json(MapConfig), ...errors },
}), async (c) => {
  const m = (await getSettings()).map
  const google = m.enabled && m.provider === 'google' && m.google.apiKey ? { apiKey: m.google.apiKey, mapId: m.google.mapId, mapType: m.google.mapType } : null
  return c.json({ enabled: m.enabled, provider: google ? 'google' as const : 'osm' as const, tileUrl: m.tileUrl, attribution: m.attribution, google }, 200)
})

searchRoutes.openapi(createRoute({
  method: 'get', path: '/map/markers', tags: ['Map'], security: secured, summary: 'Every located photo: [id, lat, lon, takenAt, type]',
  request: { query: z.object({ dateFrom: day.optional(), dateTo: day.optional(), includeArchived: z.enum(['true', 'false']).optional() }) },
  responses: { 200: json(z.array(z.object({ id: z.string(), lat: z.number(), lon: z.number(), takenAt: z.string(), type: z.enum(['image', 'video']) })).openapi('MapMarkers')), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const list = await db.select({ id: a.id, lat: a.latitude, lon: a.longitude, takenAt: a.takenAt, type: a.type }).from(a).where(and(
    librarySql(await scopeOf(c), 'all', q.includeArchived === 'true'), isNotNull(a.latitude), isNotNull(a.longitude),
    q.dateFrom ? gte(a.takenAt, `${q.dateFrom} 00:00:00`) : undefined,
    q.dateTo ? lt(a.takenAt, sql`(${q.dateTo}::date + 1)::timestamp`) : undefined,
  )).orderBy(desc(a.takenAt))
  return c.json(list.map((r) => ({ id: r.id, lat: r.lat!, lon: r.lon!, takenAt: isoLocal(r.takenAt), type: r.type })), 200)
})

// ---------- Memories ----------

const Memory = z.object({ year: z.number(), yearsAgo: z.number(), title: z.string(), items: z.array(TimelineAsset) }).openapi('Memory')

searchRoutes.openapi(createRoute({
  method: 'get', path: '/memories', tags: ['Memories'], security: secured, summary: '"On this day": photos from around today\'s date in earlier years',
  request: { query: z.object({ date: day.optional().openapi({ description: "Today's local date (defaults to the server's)" }), days: z.coerce.number().int().min(0).max(7).default(3), perYear: z.coerce.number().int().min(1).max(50).default(12) }) },
  responses: { 200: json(z.array(Memory)), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const today = q.date ?? new Date().toLocaleDateString('sv-SE')
  const [y, m, d0] = today.split('-').map(Number)
  const d = m === 2 && d0 === 29 ? 28 : d0
  // Distance in days to this month/day in the photo's own year (and neighbours, for dates near New Year).
  const dist = sql`least(
    abs(${a.takenAt}::date - make_date(extract(year from ${a.takenAt})::int, ${m}, ${d})),
    abs(${a.takenAt}::date - make_date(extract(year from ${a.takenAt})::int + 1, ${m}, ${d})),
    abs(${a.takenAt}::date - make_date(extract(year from ${a.takenAt})::int - 1, ${m}, ${d})))`
  const s = await scopeOf(c)
  const list = await rows<any>(sql`
    select * from (
      select ${a.id} id, ${a.type} type, ${a.status} status, ${a.width} width, ${a.height} height, ${a.takenAt}::text taken_at, ${a.durationMs} duration_ms,
        ${a.isFavorite} is_favorite, ${a.thumbhash} thumbhash, ${a.ownerId} owner_id, ${a.edits} edits, ${a.editedAt} edited_at, extract(year from ${a.takenAt})::int yr,
        row_number() over (partition by extract(year from ${a.takenAt}) order by ${a.isFavorite} desc, random()) rn
      from ${a}
      where ${librarySql(s)} and ${a.status} = 'ready'
        and ${a.takenAt} < (${today}::date - 300)::timestamp
        and ${dist} <= ${q.days}
    ) t where rn <= ${q.perYear} order by yr desc, taken_at asc`)
  const byYear = new Map<number, any[]>()
  for (const r of list) {
    const arr = byYear.get(r.yr) ?? []
    arr.push(rawItem(r, s.uid))
    byYear.set(r.yr, arr)
  }
  return c.json([...byYear].map(([year, items]) => ({ year, yearsAgo: y - year, title: y - year === 1 ? '1 year ago' : `${y - year} years ago`, items })), 200)
})

/** Map a raw snake_case row (from rows()) to a TimelineAsset. */
const rawItem = (r: any, uid: string) => toTimeline({
  id: r.id, type: r.type, status: r.status, width: r.width, height: r.height, takenAt: String(r.taken_at), durationMs: r.duration_ms,
  isFavorite: r.is_favorite, thumbhash: r.thumbhash, deletedAt: null, ownerId: r.owner_id, edits: r.edits,
  editedAt: r.edited_at ? new Date(r.edited_at) : null,
}, uid)

const MemoryCard = z.object({
  id: z.string().openapi({ description: 'Stable key for this card on this date', example: 'onthisday:2022' }),
  kind: z.enum(['onthisday', 'trip', 'year', 'season', 'spotlight', 'place', 'videos', 'favorites']),
  title: z.string().openapi({ example: '2 years ago' }),
  subtitle: z.string().openapi({ example: 'Jul 4, 2024' }),
  coverId: z.string().openapi({ description: 'The asset to show on the card' }),
  accent: z.string().openapi({ description: 'Hex colour for the card decoration', example: '#06b6d4' }),
  items: z.array(TimelineAsset).openapi({ description: 'The story, in time order' }),
}).openapi('MemoryCard')

searchRoutes.openapi(createRoute({
  method: 'get', path: '/memories/feed', tags: ['Memories'], security: secured,
  summary: 'The memories carousel: on this day, trips, years, seasons, bursts and places',
  description: 'Built from dates, places, favorites, media type and look-alike photo hashes only. The same cards all day, a new mix tomorrow.',
  request: { query: z.object({ date: day.optional().openapi({ description: "Today's local date (seeds the picks)" }), limit: z.coerce.number().int().min(1).max(20).default(10) }) },
  responses: { 200: json(z.array(MemoryCard)), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const date = q.date ?? new Date().toLocaleDateString('sv-SE')
  const s = await scopeOf(c)
  const list = await db.select({ ...timelineCols, city: a.city, country: a.country, phash: a.phash, lat: a.latitude, lon: a.longitude })
    .from(a).where(and(librarySql(s), eq(a.status, 'ready'))).orderBy(a.takenAt)
  // Trips need located photos; bursts need the look-alike hashes of images.
  const located = list.filter((r) => r.lat != null && r.lon != null)
  const { home, trips } = findTrips(located as unknown as TripPhoto[], {})
  const hashed = list.filter((r) => r.type === 'image' && r.phash)
  const similarGroups = groupSimilar(hashed.map((r) => r.phash!), 5).map((idx) => idx.map((i) => hashed[i]!.id))
  const photos: FeedPhoto[] = list.map((r) => ({
    id: r.id, takenAt: r.takenAt, type: r.type, isFavorite: r.ownerId === s.uid && r.isFavorite, city: r.city, country: r.country,
  }))
  const cards = buildMemoryFeed(photos, { date, trips, similarGroups, homeLat: home?.lat ?? null, maxCards: q.limit })
  const byId = new Map(list.map((r) => [r.id, r]))
  return c.json(cards.map(({ itemIds, ...card }) => ({ ...card, items: itemIds.map((id) => toTimeline(byId.get(id)!, s.uid)) })), 200)
})

const Rediscover = z.object({ date: z.string(), title: z.string(), place: z.string().nullable(), items: z.array(TimelineAsset) }).openapi('RediscoverDay')

searchRoutes.openapi(createRoute({
  method: 'get', path: '/memories/rediscover', tags: ['Memories'], security: secured,
  summary: 'A few random days from the past to look back on (the same picks all day, new ones tomorrow)',
  request: { query: z.object({ date: day.optional().openapi({ description: "Today's local date (seeds the pick)" }), count: z.coerce.number().int().min(1).max(10).default(4) }) },
  responses: { 200: json(z.array(Rediscover)), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const today = q.date ?? new Date().toLocaleDateString('sv-SE')
  const s = await scopeOf(c)
  const scope = librarySql(s)
  const days = await rows<{ d: string; place: string | null }>(sql`
    select d::text d, place from (
      select ${a.takenAt}::date d, count(*) n, mode() within group (order by coalesce(${a.city}, ${a.country})) place
      from ${a} where ${scope} and ${a.status} = 'ready' and ${a.takenAt} < (${today}::date - 60)::timestamp
      group by 1 having count(*) >= 3
    ) t order by md5(d::text || ${today}) limit ${q.count}`)
  if (!days.length) return c.json([], 200)
  const list = await rows<any>(sql`
    select * from (
      select ${a.id} id, ${a.type} type, ${a.status} status, ${a.width} width, ${a.height} height, ${a.takenAt}::text taken_at, ${a.durationMs} duration_ms,
        ${a.isFavorite} is_favorite, ${a.thumbhash} thumbhash, ${a.ownerId} owner_id, ${a.edits} edits, ${a.editedAt} edited_at, ${a.takenAt}::date::text d,
        row_number() over (partition by ${a.takenAt}::date order by ${a.isFavorite} desc, md5(${a.id}::text || ${today})) rn
      from ${a} where ${scope} and ${a.status} = 'ready' and ${a.takenAt}::date::text in ${days.map((x) => x.d)}
    ) t where rn <= 12 order by taken_at asc`)
  const fmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  return c.json(days.map((x) => ({
    date: x.d, place: x.place, title: fmt.format(new Date(`${x.d}T12:00:00Z`)),
    items: list.filter((r) => r.d === x.d).map((r) => rawItem(r, s.uid)),
  })), 200)
})

const Trip = z.object({
  key: z.string().openapi({ description: 'startDate_endDate' }),
  title: z.string().openapi({ example: 'Trip to Paris, Jun 2024' }),
  place: z.string().nullable(), country: z.string().nullable(),
  startDate: z.string(), endDate: z.string(), days: z.number(), count: z.number(),
  distanceKm: z.number().openapi({ description: 'How far from home, roughly' }),
  items: z.array(TimelineAsset).openapi({ description: 'Up to 60 photos spread over the trip' }),
}).openapi('Trip')

searchRoutes.openapi(createRoute({
  method: 'get', path: '/memories/trips', tags: ['Memories'], security: secured,
  summary: 'Trips found from photo locations: days in a row spent far from home, newest first',
  description: 'Home is the area where you took photos on the most days. Needs GPS in the photos; place names need the geodata download.',
  request: { query: z.object({ minKm: z.coerce.number().int().min(20).max(2000).default(100), limit: z.coerce.number().int().min(1).max(200).default(50) }) },
  responses: { 200: json(z.object({ home: z.object({ lat: z.number(), lon: z.number(), place: z.string().nullable() }).nullable(), trips: z.array(Trip) }).openapi('TripsResult')), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const s = await scopeOf(c)
  const list = await db.select({ ...timelineCols, lat: a.latitude, lon: a.longitude, city: a.city, country: a.country }).from(a)
    .where(and(librarySql(s), eq(a.status, 'ready'), isNotNull(a.latitude), isNotNull(a.longitude))).orderBy(a.takenAt)
  const { home, trips } = findTrips(list as unknown as TripPhoto[], { minKm: q.minKm })
  const byId = new Map(list.map((r) => [r.id, r]))
  return c.json({
    home,
    trips: trips.slice(0, q.limit).map((t) => ({ ...t, items: t.itemIds.map((id) => toTimeline(byId.get(id)!, s.uid)), itemIds: undefined })),
  }, 200)
})

// ---------- Duplicates ----------

const DupAsset = TimelineAsset.extend({ originalFilename: z.string(), sizeBytes: z.number(), mimeType: z.string(), cameraModel: z.string().nullable() })
const DupGroup = z.object({ key: z.string(), suggestedKeepId: z.string(), assets: z.array(DupAsset) }).openapi('DuplicateGroup')

searchRoutes.openapi(createRoute({
  method: 'get', path: '/duplicates', tags: ['Duplicates'], security: secured, summary: 'Groups of look-alike photos (resized copies, re-saves, edits, burst shots)',
  request: { query: z.object({ threshold: z.coerce.number().int().min(0).max(12).default(5).openapi({ description: 'Max differing bits of the 64-bit image hash (0 = identical looking)' }) }) },
  responses: { 200: json(z.object({
    groups: z.array(DupGroup), hashed: z.number(), unhashed: z.number(),
    smart: z.boolean().openapi({ description: 'Smart search vectors were used too (edited copies, burst shots)' }),
  }).openapi('DuplicatesResult')), ...errors },
}), async (c) => {
  const s = await scopeOf(c)
  const uid = s.uid
  const { threshold } = c.req.valid('query')
  // Across both libraries with a Duo (exact copies are already stored once and hidden, so these are look-alikes).
  const scope = librarySql(s, 'all', true)
  const list = await db.select({ ...timelineCols, phash: a.phash, originalFilename: a.originalFilename, sizeBytes: a.sizeBytes, mimeType: a.mimeType, cameraModel: a.cameraModel })
    .from(a).where(and(scope, eq(a.type, 'image'), isNotNull(a.phash)))
  const [{ n: unhashed }] = await db.select({ n: sql<number>`count(*)::int` }).from(a).where(and(scope, eq(a.type, 'image'), isNull(a.phash)))
  const dismissed = new Set((await db.select({ k: schema.duplicateDismissals.groupKey }).from(schema.duplicateDismissals).where(eq(schema.duplicateDismissals.ownerId, uid))).map((r) => r.k))
  const hashGroups = groupSimilar(list.map((r) => r.phash!), threshold)
  // With Smart search on, photos that look alike to the model join in: edits, crops, filters, bursts.
  const { groups: found, smart } = await lookAlikeGroups(list.map((r) => ({ id: r.id, takenAt: r.takenAt, phash: r.phash })), hashGroups, threshold)
  const groups = found.map((idx) => {
    const members = idx.map((i) => list[i])
    const key = sha256(members.map((m) => m.id).sort().join(',')).slice(0, 32)
    // Keep the biggest picture (one of mine: a partner's copy can't be trashed from here); break ties by file size.
    const best = [...members].sort((x, y) => Number(y.ownerId === uid) - Number(x.ownerId === uid) || ((y.width ?? 0) * (y.height ?? 0)) - ((x.width ?? 0) * (x.height ?? 0)) || Number(y.sizeBytes) - Number(x.sizeBytes))[0]
    return {
      key, suggestedKeepId: best.id,
      assets: members.sort((x, y) => x.takenAt.localeCompare(y.takenAt)).map(({ phash, ...m }) => ({ ...toTimeline(m, uid), sizeBytes: Number(m.sizeBytes) })),
    }
  }).filter((g) => !dismissed.has(g.key))
  groups.sort((x, y) => y.assets[0].takenAt.localeCompare(x.assets[0].takenAt))
  return c.json({ groups: groups.slice(0, 500), hashed: list.length, unhashed, smart }, 200)
})

searchRoutes.openapi(createRoute({
  method: 'post', path: '/duplicates/dismiss', tags: ['Duplicates'], security: secured, summary: 'Mark a group as "not duplicates" so it stops showing',
  request: { body: body(z.object({ keys: z.array(z.string().max(64)).min(1).max(500) })) }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  await db.insert(schema.duplicateDismissals).values(c.req.valid('json').keys.map((groupKey) => ({ ownerId: uid, groupKey }))).onConflictDoNothing()
  return c.json({ ok: true }, 200)
})

searchRoutes.openapi(createRoute({
  method: 'post', path: '/duplicates/reset', tags: ['Duplicates'], security: secured, summary: 'Show dismissed groups again',
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  await db.delete(schema.duplicateDismissals).where(eq(schema.duplicateDismissals.ownerId, currentUser(c).id))
  return c.json({ ok: true }, 200)
})
