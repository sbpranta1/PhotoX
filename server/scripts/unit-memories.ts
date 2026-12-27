// Unit tests for the memories feed selection. Run: bun scripts/unit-memories.ts
import { buildMemoryFeed, pickItems, seasonLabel, seasonOf, seasonStartMonth, type FeedPhoto, type MemoryCard } from '../src/media/memories'
import type { FoundTrip } from '../src/media/trips'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}

const photo = (id: string, takenAt: string, o: Partial<FeedPhoto> = {}): FeedPhoto =>
  ({ id, takenAt: `${takenAt}${takenAt.length === 10 ? ' 12:00:00' : ''}`, type: 'image', isFavorite: false, city: null, country: null, ...o })

/** `n` photos on one day, ids prefixed with `p`. */
const day = (p: string, date: string, n: number, o: Partial<FeedPhoto> = {}) =>
  Array.from({ length: n }, (_, i) => photo(`${p}-${i}`, `${date} ${String(8 + i).padStart(2, '0')}:00:00`, o))

const kinds = (cards: MemoryCard[]) => cards.map((c) => c.kind)
const find = (cards: MemoryCard[], kind: string) => cards.find((c) => c.kind === kind)

// --- Seasons (northern default, southern flip, December boundary)
t('Dec is Winter of that year', seasonLabel(seasonOf(2025, 12)) === 'Winter 2025')
t('Jan belongs to the winter that started in December', seasonLabel(seasonOf(2026, 1)) === 'Winter 2025')
t('Feb belongs to the same winter', seasonLabel(seasonOf(2026, 2)) === 'Winter 2025')
t('Mar is spring', seasonLabel(seasonOf(2026, 3)) === 'Spring 2026')
t('Jul is summer', seasonLabel(seasonOf(2026, 7)) === 'Summer 2026')
t('Oct is autumn', seasonLabel(seasonOf(2026, 10)) === 'Autumn 2026')
t('southern Dec is summer', seasonLabel(seasonOf(2025, 12, true)) === 'Summer 2025')
t('southern Jan is still that summer', seasonLabel(seasonOf(2026, 1, true)) === 'Summer 2025')
t('southern Jul is winter', seasonLabel(seasonOf(2026, 7, true)) === 'Winter 2026')
t('winter opens in December up north', seasonStartMonth('Winter') === 12)
t('summer opens in December down south', seasonStartMonth('Summer', true) === 12)

// --- pickItems: favourites first, capped, chronological
{
  const list = [...day('a', '2024-07-04', 10), ...day('f', '2024-07-04', 4, { isFavorite: true })]
  const picked = pickItems(list, 6)
  t('pickItems caps', picked.length === 6, picked.length)
  t('pickItems keeps time order', picked.every((p, i) => i === 0 || p.takenAt >= picked[i - 1]!.takenAt))
  t('pickItems prefers favourites', picked.filter((p) => p.isFavorite).length === 3, picked.map((p) => p.id))
  t('pickItems returns everything under the cap', pickItems(list.slice(0, 5), 40).length === 5)
}

// --- On this day: threshold and titles
{
  const near = (n: number) => buildMemoryFeed(day('o', '2024-06-20', n), { date: '2026-06-21' })
  t('3 photos are not a memory', kinds(near(3)).includes('onthisday') === false, kinds(near(3)))
  const c = find(near(4), 'onthisday')!
  t('4 photos are', !!c)
  t('on this day title counts years', c.title === '2 years ago', c.title)
  t('on this day subtitle is the date', c.subtitle === 'Jun 20, 2024', c.subtitle)
  const one = find(buildMemoryFeed(day('o', '2025-06-21', 4), { date: '2026-06-21' }), 'onthisday')!
  t('one year ago is singular', one.title === '1 year ago', one.title)
  const far = buildMemoryFeed(day('o', '2024-06-01', 6), { date: '2026-06-21' })
  t('photos outside the window are not "on this day"', !kinds(far).includes('onthisday'), kinds(far))
  const sameYear = buildMemoryFeed(day('o', '2026-06-20', 6), { date: '2026-06-21' })
  t('this year is not a memory yet', !kinds(sameYear).includes('onthisday'), kinds(sameYear))
}

// --- Trips
{
  const items = day('t', '2024-06-10', 8)
  const trip: FoundTrip = {
    key: '2024-06-10_2024-06-14', title: 'Trip to Paris, Jun 2024', place: 'Paris', country: 'France',
    startDate: '2024-06-10', endDate: '2024-06-14', days: 5, count: 8, distanceKm: 900, itemIds: items.map((p) => p.id),
  }
  const c = find(buildMemoryFeed(items, { date: '2026-02-02', trips: [trip] }), 'trip')!
  t('trip title is the place', c.title === 'Trip to Paris', c.title)
  t('trip subtitle is the month', c.subtitle === 'Jun 2024', c.subtitle)
  t('trip card id is stable', c.id === 'trip:2024-06-10_2024-06-14', c.id)
  const noPlace = find(buildMemoryFeed(items, { date: '2026-02-02', trips: [{ ...trip, place: null, country: null }] }), 'trip')!
  t('trip with no place falls back to its length', noPlace.title === '5-day trip', noPlace.title)
  t('one-day trip with no place', find(buildMemoryFeed(items, { date: '2026-02-02', trips: [{ ...trip, place: null, country: null, days: 1 }] }), 'trip')!.title === 'Day trip')
  t('trip with no place keeps the month subtitle', noPlace.subtitle === 'Jun 2024', noPlace.subtitle)
}

// --- Spotlight (bursts): look-alike groups inside one day
{
  const burst = day('b', '2024-08-09', 5)
  const ids = burst.map((p) => p.id)
  const cards = buildMemoryFeed(burst, { date: '2026-02-02', similarGroups: [ids] })
  t('a burst of 5 is a spotlight', !!find(cards, 'spotlight'), kinds(cards))
  const small = buildMemoryFeed(burst, { date: '2026-02-02', similarGroups: [ids.slice(0, 2)] })
  t('a pair is not a burst', !find(small, 'spotlight'), kinds(small))
  const spread = [...day('x', '2024-08-09', 2), ...day('y', '2024-09-09', 2)]
  const acrossDays = buildMemoryFeed(spread, { date: '2026-02-02', similarGroups: [spread.map((p) => p.id)] })
  t('look-alikes on different days are not a burst', !find(acrossDays, 'spotlight'), kinds(acrossDays))
}

// --- Same place, different years
{
  const three = ['2022-05-05', '2023-05-05', '2024-05-05'].flatMap((d, i) => day(`p${i}`, d, 2, { city: 'Lisbon' }))
  const c = find(buildMemoryFeed(three, { date: '2026-02-02' }), 'place')!
  t('a city across 3 years is a place card', !!c, kinds(buildMemoryFeed(three, { date: '2026-02-02' })))
  t('place title is the city', c?.title === 'Lisbon', c?.title)
  t('place subtitle explains it', c?.subtitle === 'Same place, different years', c?.subtitle)
  const two = ['2023-05-05', '2024-05-05'].flatMap((d, i) => day(`q${i}`, d, 3, { city: 'Lisbon' }))
  t('two years is not enough', !find(buildMemoryFeed(two, { date: '2026-02-02' }), 'place'))
}

// --- Videos and favorites from a year
{
  const vids = day('v', '2024-03-03', 5, { type: 'video' })
  const c = find(buildMemoryFeed(vids, { date: '2026-02-02' }), 'videos')!
  t('videos card', c?.title === 'Your videos from 2024', c?.title)
  t('videos subtitle counts', c?.subtitle === '5 videos', c?.subtitle)
  t('4 videos are needed', !find(buildMemoryFeed(day('v', '2024-03-03', 3, { type: 'video' }), { date: '2026-02-02' }), 'videos'))
  const favs = day('h', '2024-03-03', 4, { isFavorite: true })
  const f = find(buildMemoryFeed(favs, { date: '2026-02-02' }), 'favorites')!
  t('favorites card', f?.title === 'Favorites from 2024', f?.title)
}

// --- Year in review: December/January show the year that just closed
{
  const lib = [...day('y1', '2025-03-03', 6), ...day('y2', '2025-09-09', 6), ...day('y3', '2024-04-04', 6)]
  const dec = find(buildMemoryFeed(lib, { date: '2025-12-20' }), 'year')!
  t('December reviews the closing year', dec?.title === '2025', dec?.title)
  const jan = find(buildMemoryFeed(lib, { date: '2026-01-10' }), 'year')!
  t('January reviews the year that just ended', jan?.title === '2025', jan?.title)
  t('year subtitle', jan?.subtitle === 'Year in review', jan?.subtitle)
  const mid = find(buildMemoryFeed(lib, { date: '2026-06-06' }), 'year')!
  t('mid-year picks some past year', mid != null && ['2024', '2025'].includes(mid.title), mid?.title)
  t('year in review spreads over months', new Set(dec.itemIds.map((id) => id.slice(0, 2))).size === 2, dec.itemIds)
}

// --- A varied library: determinism, caps, mixing
const library: FeedPhoto[] = [
  ...day('a', '2024-06-20', 8),
  ...day('b', '2023-06-19', 8, { city: 'Porto' }),
  ...day('c', '2022-06-21', 8, { city: 'Porto' }),
  ...day('d', '2021-06-20', 8, { city: 'Porto' }),
  ...day('e', '2024-01-10', 8, { isFavorite: true }),
  ...day('f', '2024-02-10', 8, { type: 'video' }),
  ...day('g', '2023-11-11', 8),
  ...day('h', '2022-08-08', 8),
  ...day('i', '2024-12-24', 8),
  ...day('j', '2025-07-07', 8, { city: 'Porto' }),
]
{
  const burstIds = library.filter((p) => p.id.startsWith('g-')).map((p) => p.id)
  const opts = { date: '2026-06-21', similarGroups: [burstIds] }
  const first = buildMemoryFeed(library, opts)
  const again = buildMemoryFeed(library, opts)
  t('same date, same feed', JSON.stringify(first) === JSON.stringify(again))
  const tomorrow = buildMemoryFeed(library, { ...opts, date: '2026-06-22' })
  t('a new day mixes differently', JSON.stringify(tomorrow) !== JSON.stringify(first))
  t('at most 10 cards', first.length <= 10, first.length)
  t('cards are capped by the limit', buildMemoryFeed(library, { ...opts, maxCards: 3 }).length === 3)
  t('items are capped', first.every((c) => c.itemIds.length <= 40))
  t('items are capped by maxItems', buildMemoryFeed(library, { ...opts, maxItems: 5 }).every((c) => c.itemIds.length <= 5))
  t('every card has a cover from its items', first.every((c) => c.itemIds.includes(c.coverId)))
  t('every card has an accent colour', first.every((c) => /^#[0-9a-f]{6}$/.test(c.accent)))
  t('card ids are unique', new Set(first.map((c) => c.id)).size === first.length)
  t('on this day comes first', first[0]!.kind === 'onthisday', kinds(first))
  t('the feed mixes kinds', new Set(kinds(first)).size >= 4, kinds(first))
  t('accents are stable per date', buildMemoryFeed(library, opts).map((c) => c.accent).join() === first.map((c) => c.accent).join())
  t('empty library has no cards', buildMemoryFeed([], { date: '2026-06-21' }).length === 0)
  t('a tiny library has no cards', buildMemoryFeed(day('z', '2024-06-20', 2), { date: '2026-06-21' }).length === 0)
  const video = first.find((c) => c.kind === 'videos')
  t('a video card covers with a video when there is no photo', video == null || video.itemIds.includes(video.coverId))
}

console.log(`\n${pass} passed, ${failN} failed`)
if (failN) process.exit(1)
