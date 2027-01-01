import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Calendar, Camera, Film, Heart, History, Image as ImageIcon, MapPin, Plane, Search, SearchX, Sparkles, Users, X } from 'lucide-react'
import { api, ok, thumbUrl, thumbVer, type TimelineAsset } from '../api/client'
import { AssetGrid } from '../components/AssetGrid'
import { PageHeader } from '../components/Layout'
import { SelectionBar } from '../components/SelectionBar'
import { Viewer } from '../components/Viewer'
import { Button, Empty, PageSpinner, cx } from '../components/ui'
import { firstName, useDuo } from './Duo'
import { PeopleRow } from './People'

const FILTER_KEYS = ['q', 'type', 'camera', 'city', 'country', 'year', 'favorite', 'hasLocation', 'includeArchived', 'who'] as const
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>

function Chip({ active, onClick, children, onClear }: { active?: boolean; onClick?: () => void; children: React.ReactNode; onClear?: () => void }) {
  return (
    <span className={cx('inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border text-sm transition',
      active ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300' : 'border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900')}>
      <button onClick={onClick} className={cx('flex h-full items-center gap-1.5', onClear ? 'pl-3' : 'px-3')}>{children}</button>
      {onClear && <button onClick={onClear} className="mr-1.5 rounded-full p-0.5 hover:bg-black/10 dark:hover:bg-white/10" aria-label="Remove filter"><X className="size-3.5" /></button>}
    </span>
  )
}

function SelectChip({ icon: I, label, anyLabel, value, options, onChange }: { icon: typeof X; label: string; anyLabel?: string; value?: string; options: { value: string; label: string; count?: number }[]; onChange: (v?: string) => void }) {
  if (!options.length && !value) return null
  return (
    <label className={cx('relative inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border pl-3 pr-3 text-sm transition',
      value ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300' : 'border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900')}>
      <I className="size-4" />
      <span className="max-w-44 truncate">{value ? options.find((o) => o.value === value)?.label ?? value : label}</span>
      <select className="absolute inset-0 cursor-pointer opacity-0" value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)} aria-label={label}>
        <option value="">{anyLabel ?? `Any ${label.toLowerCase()}`}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}{o.count != null ? ` (${o.count})` : ''}</option>)}
      </select>
    </label>
  )
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const qc = useQueryClient()
  const f: Filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v)) as Filters
  const active = Object.keys(f).length > 0
  const set = (k: keyof Filters, v?: string) => { const p = new URLSearchParams(params); v ? p.set(k, v) : p.delete(k); setParams(p, { replace: true }) }
  const sugg = useQuery({ queryKey: ['search', 'suggestions'], queryFn: () => ok(api.GET('/api/search/suggestions')), staleTime: 60_000 })

  const query = useMemo(() => ({
    q: f.q, type: f.type as 'image' | 'video' | undefined, camera: f.camera, city: f.city, country: f.country,
    dateFrom: f.year ? `${f.year}-01-01` : undefined, dateTo: f.year ? `${f.year}-12-31` : undefined,
    favorite: f.favorite as 'true' | undefined, hasLocation: f.hasLocation as 'true' | 'false' | undefined, includeArchived: f.includeArchived as 'true' | undefined,
    who: f.who as 'mine' | 'partner' | undefined,
  }), [params.toString()]) // eslint-disable-line
  const res = useInfiniteQuery({
    queryKey: ['search', query], enabled: active, initialPageParam: 0,
    queryFn: ({ pageParam }) => ok(api.GET('/api/search', { params: { query: { ...query, limit: 200, cursor: pageParam } } })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
  const items = useMemo(() => res.data?.pages.flatMap((p) => p.items) ?? [], [res.data])
  const total = res.data?.pages[0]?.total ?? 0
  const smart = !!res.data?.pages[0]?.smart

  const [viewing, setViewing] = useState<number | null>(null)
  const [sel, setSel] = useState<Set<string>>(() => new Set())
  const toggle = useCallback((id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n }), [])
  const refresh = () => { qc.invalidateQueries({ queryKey: ['search'] }); qc.invalidateQueries({ queryKey: ['timeline'] }) }
  const s = sugg.data
  const duo = useDuo().data?.duo
  const partner = duo?.status === 'active' ? duo.partner : null

  return (
    <div className="pb-16">
      {sel.size > 0 && <SelectionBar view="timeline" ids={[...sel]} items={items} onClear={() => setSel(new Set())} onDone={refresh} />}
      <PageHeader title={f.q ? `"${f.q}"` : 'Explore'} sub={active && res.data ? `${total.toLocaleString()} result${total === 1 ? '' : 's'}${smart ? ', including photos matched by what is in them' : ''}` : 'Find photos by place, camera, year, file name, or what is in them.'} />
      <form className="px-4 pb-3 sm:hidden" onSubmit={(e) => { e.preventDefault(); set('q', String(new FormData(e.currentTarget).get('q') ?? '').trim() || undefined) }}>
        <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" /><input name="q" defaultValue={f.q} key={f.q} className="input pl-9" placeholder="Search, e.g. beach, food, screenshots" /></div>
      </form>
      <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 pb-4 sm:px-6">
        <Chip active={f.type === 'image'} onClick={() => set('type', f.type === 'image' ? undefined : 'image')}><ImageIcon className="size-4" />Photos</Chip>
        <Chip active={f.type === 'video'} onClick={() => set('type', f.type === 'video' ? undefined : 'video')}><Film className="size-4" />Videos</Chip>
        <Chip active={!!f.favorite} onClick={() => set('favorite', f.favorite ? undefined : 'true')}><Heart className="size-4" />Favorites</Chip>
        <SelectChip icon={MapPin} label="Place" value={f.city} options={(s?.cities ?? []).map((c) => ({ value: c.value, label: c.label, count: c.count }))} onChange={(v) => set('city', v)} />
        <SelectChip icon={MapPin} label="Country" value={f.country} options={s?.countries ?? []} onChange={(v) => set('country', v)} />
        <SelectChip icon={Camera} label="Camera" value={f.camera} options={s?.cameras ?? []} onChange={(v) => set('camera', v)} />
        <SelectChip icon={Calendar} label="Year" value={f.year} options={s?.years ?? []} onChange={(v) => set('year', v)} />
        {(partner || f.who) && <SelectChip icon={Users} label="Whose" anyLabel="Everyone's" value={f.who} options={[{ value: 'mine', label: 'Me' }, { value: 'partner', label: partner ? firstName(partner.name) : 'Partner' }]} onChange={(v) => set('who', v)} />}
        <Chip active={f.hasLocation === 'false'} onClick={() => set('hasLocation', f.hasLocation === 'false' ? undefined : 'false')}>No location</Chip>
        <Chip active={!!f.includeArchived} onClick={() => set('includeArchived', f.includeArchived ? undefined : 'true')}>Include archived</Chip>
        {active && <Button variant="ghost" size="sm" className="h-9 shrink-0" onClick={() => setParams(new URLSearchParams(), { replace: true })}>Clear all</Button>}
      </div>

      {!active ? <ExploreHome onPick={(k, v) => set(k, v)} /> : res.isPending ? <PageSpinner /> : res.isError ? (
        <p className="px-6 text-sm text-red-600">{res.error.message}</p>
      ) : items.length === 0 ? (
        <Empty icon={<SearchX className="size-10" />} title="Nothing found">Try fewer words or remove a filter. Search looks at file names, captions, cameras, lenses and place names. To find photos by what is in them (food, beach, screenshots), an admin can turn on Smart search under Admin › Maps, people & sharing.</Empty>
      ) : (
        <div className="px-2 sm:px-4">
          <AssetGrid items={items} onOpen={setViewing} sel={sel} onToggle={toggle} />
          {res.hasNextPage && <div className="flex justify-center py-6"><Button onClick={() => res.fetchNextPage()} loading={res.isFetchingNextPage}>Show more</Button></div>}
        </div>
      )}
      {viewing != null && items[viewing] && (
        <Viewer view="timeline" items={items} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} onChanged={refresh} />
      )}
    </div>
  )
}

function ExploreHome({ onPick }: { onPick: (k: keyof Filters, v: string) => void }) {
  const sugg = useQuery({ queryKey: ['search', 'suggestions'], queryFn: () => ok(api.GET('/api/search/suggestions')), staleTime: 60_000 })
  const s = sugg.data
  if (sugg.isPending) return <PageSpinner />
  if (!s || (!s.cities.length && !s.cameras.length && !s.years.length)) return <><PeopleRow /><Looks /><Empty icon={<Sparkles className="size-10" />} title="Nothing to explore yet">Once photos are uploaded, places, cameras and years show up here.</Empty></>
  const Group = ({ title, icon: I, items, k }: { title: string; icon: typeof X; items: { value: string; label: string; count: number }[]; k: keyof Filters }) => !items.length ? null : (
    <section className="px-4 pb-6 sm:px-6">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-zinc-500"><I className="size-4" />{title}</h2>
      <div className="flex flex-wrap gap-2">
        {items.slice(0, 30).map((x) => (
          <button key={x.value} onClick={() => onPick(k, x.value)} className="rounded-xl border border-zinc-200 px-3 py-2 text-left text-sm transition hover:border-brand-400 hover:bg-brand-50 dark:border-zinc-800 dark:hover:bg-brand-500/10">
            <span className="font-medium">{x.label}</span><span className="ml-2 text-xs text-zinc-500">{x.count.toLocaleString()}</span>
          </button>
        ))}
      </div>
    </section>
  )
  return (
    <>
      <PeopleRow />
      <Looks />
      <Group title="Places" icon={MapPin} items={s.cities} k="city" />
      <Group title="Countries" icon={MapPin} items={s.countries} k="country" />
      <Group title="Years" icon={Calendar} items={s.years} k="year" />
      <Group title="Cameras" icon={Camera} items={s.cameras} k="camera" />
    </>
  )
}

export const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

type Card = { key: string; title: string; sub: string; items: TimelineAsset[] }

/** Horizontal strip of memory cards; clicking one opens its photos in the viewer. */
function CardStrip({ title, icon: I, cards }: { title: string; icon: typeof X; cards: Card[] }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState<{ items: TimelineAsset[]; index: number } | null>(null)
  if (!cards.length) return null
  return (
    <section className="px-4 pb-6 sm:px-6">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-zinc-500"><I className="size-4" />{title}</h2>
      <div className="no-scrollbar flex gap-3 overflow-x-auto pb-1">
        {cards.map((c) => {
          const cover = c.items.find((x) => x.type === 'image') ?? c.items[0]
          if (!cover) return null
          return (
            <button key={c.key} onClick={() => setOpen({ items: c.items, index: 0 })} className="group relative aspect-[4/3] w-56 shrink-0 overflow-hidden rounded-2xl bg-zinc-200 text-left sm:w-64 dark:bg-zinc-800">
              <img src={thumbUrl(cover.id, 'thumb', thumbVer(cover))} alt="" loading="lazy" className="size-full object-cover transition duration-300 group-hover:scale-105" />
              <span className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/10 to-transparent" />
              <span className="absolute inset-x-3 bottom-3 text-white">
                <span className="block text-sm font-semibold leading-tight">{c.title}</span>
                <span className="text-xs text-white/80">{c.sub}</span>
              </span>
            </button>
          )
        })}
      </div>
      {open && <Viewer view="timeline" items={open.items} index={open.index} onIndex={(i) => setOpen({ ...open, index: i })} onClose={() => setOpen(null)}
        onChanged={() => { qc.invalidateQueries({ queryKey: ['memories'] }); qc.invalidateQueries({ queryKey: ['timeline'] }) }} />}
    </section>
  )
}

const shortDate = (d: string, year = true) => new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })
const items = (n: number) => `${n.toLocaleString()} item${n === 1 ? '' : 's'}`

/** Rediscover (random days from the past) and Trips (runs of days far from home). */
function Looks() {
  const date = todayLocal()
  const re = useQuery({ queryKey: ['memories', 'rediscover', date], queryFn: () => ok(api.GET('/api/memories/rediscover', { params: { query: { date } } })), staleTime: 10 * 60_000 })
  const trips = useQuery({ queryKey: ['memories', 'trips'], queryFn: () => ok(api.GET('/api/memories/trips')), staleTime: 10 * 60_000 })
  const reCards: Card[] = (re.data ?? []).map((d) => ({ key: d.date, title: d.title, sub: [d.place, items(d.items.length)].filter(Boolean).join(' · '), items: d.items }))
  const tripCards: Card[] = (trips.data?.trips ?? []).map((t) => ({
    key: t.key, title: t.title,
    sub: `${t.startDate === t.endDate ? shortDate(t.startDate) : `${shortDate(t.startDate, t.startDate.slice(0, 4) !== t.endDate.slice(0, 4))} to ${shortDate(t.endDate)}`} · ${items(t.count)}`,
    items: t.items,
  }))
  return (
    <>
      <CardStrip title="Rediscover" icon={History} cards={reCards} />
      <CardStrip title="Trips" icon={Plane} cards={tripCards} />
    </>
  )
}
