import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Heart, Play, Loader2, AlertTriangle, Radio, Users } from 'lucide-react'
import { api, ok, thumbUrl, thumbVer, type TimelineAsset } from '../api/client'
import { useAuth } from '../lib/auth'
import { aspectOf, estimateHeight, justify, rowTarget, type Box } from '../lib/layout'
import { dayLabel, duration, monthLabel } from '../lib/format'
import { placeholder } from '../lib/thumbhash'
import { useScrollRoot } from '../lib/scroll'
import { cx, PageSpinner } from './ui'
import { SelectionBar } from './SelectionBar'
import { Viewer } from './Viewer'

export type View = 'timeline' | 'favorites' | 'archive' | 'trash' | 'album' | 'locked'
export type Who = 'all' | 'mine' | 'partner'
const GAP = 4
const MONTH_HEADER = 56
const DAY_HEADER = 40

type Props = { view: View; albumId?: string; empty: ReactNode; header?: ReactNode; type?: 'image' | 'video'; who?: Who }

export function Timeline({ view, albumId, empty, header, type, who }: Props) {
  const qc = useQueryClient()
  const me = useAuth().user?.id ?? ''
  const w = who && who !== 'all' ? who : undefined
  const scrollRoot = useScrollRoot()
  const wrapRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const base = useMemo(() => ['timeline', view, albumId ?? null, type ?? null, w ?? 'all'] as const, [view, albumId, type, w])
  const query = useMemo(() => ({ view, albumId, type, who: w }), [view, albumId, type, w])

  const buckets = useQuery({ queryKey: [...base, 'buckets'], queryFn: () => ok(api.GET('/api/timeline/buckets', { params: { query } })) })
  const months = buckets.data ?? []
  const [wanted, setWanted] = useState<Set<string>>(() => new Set())
  const need = useCallback((m: string) => setWanted((w) => (w.has(m) ? w : new Set(w).add(m))), [])

  const results = useQueries({
    queries: months.map((b) => ({
      queryKey: [...base, 'month', b.month],
      queryFn: () => ok(api.GET('/api/timeline/bucket', { params: { query: { ...query, month: b.month } } })),
      enabled: wanted.has(b.month),
      staleTime: 60_000,
      refetchInterval: (q: { state: { data?: TimelineAsset[] } }) => (q.state.data?.some((a) => a.status === 'processing') ? 3000 : false),
    })),
  })
  const byMonth = new Map<string, TimelineAsset[]>()
  months.forEach((b, i) => { const d = results[i]?.data; if (d) byMonth.set(b.month, d) })
  const flat = useMemo(() => months.flatMap((b) => byMonth.get(b.month) ?? []), [months, ...results.map((r) => r.data)]) // eslint-disable-line

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e!.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [buckets.isSuccess])

  // ---- selection ----
  const [sel, setSel] = useState<Set<string>>(() => new Set())
  const last = useRef<string | null>(null)
  const toggle = useCallback((id: string, range: boolean) => {
    setSel((s) => {
      const n = new Set(s)
      if (range && last.current) {
        const a = flat.findIndex((x) => x.id === last.current), b = flat.findIndex((x) => x.id === id)
        if (a >= 0 && b >= 0) { for (let i = Math.min(a, b); i <= Math.max(a, b); i++) n.add(flat[i]!.id); last.current = id; return n }
      }
      n.has(id) ? n.delete(id) : n.add(id)
      last.current = id
      return n
    })
  }, [flat])
  const setMany = useCallback((ids: string[], on: boolean) => setSel((s) => { const n = new Set(s); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); return n }), [])
  const clearSel = useCallback(() => { setSel(new Set()); last.current = null }, [])
  useEffect(() => { clearSel() }, [view, albumId, clearSel])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,[contenteditable]')) return
      if (e.key === 'Escape' && sel.size) clearSel()
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && flat.length && !viewing) { e.preventDefault(); setSel(new Set(flat.map((a) => a.id))) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  // ---- viewer ----
  const [viewing, setViewing] = useState<string | null>(null)
  const open = useCallback((id: string) => setViewing(id), [])
  const viewIndex = viewing ? flat.findIndex((a) => a.id === viewing) : -1
  useEffect(() => {
    // Keep the months next to the one being viewed loaded so arrow keys can cross month boundaries.
    if (viewIndex < 0) return
    const m = flat[viewIndex]!.takenAt.slice(0, 7)
    const i = months.findIndex((b) => b.month === m)
    if (viewIndex >= flat.length - 3 && months[i + 1]) need(months[i + 1]!.month)
    if (viewIndex <= 2 && i > 0) need(months[i - 1]!.month)
  }, [viewIndex, flat, months, need])

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['timeline'] })
    qc.invalidateQueries({ queryKey: ['albums'] })
    qc.invalidateQueries({ queryKey: ['usage'] })
  }, [qc])

  if (buckets.isPending) return <PageSpinner />
  if (buckets.isError) return <div className="p-8 text-sm text-red-600">Could not load photos: {String(buckets.error.message)}</div>

  return (
    <div className="relative">
      {header}
      {sel.size > 0 && <SelectionBar view={view} albumId={albumId} ids={[...sel]} items={flat} onClear={clearSel} onDone={refresh} />}
      {months.length === 0 ? empty : (
        <div ref={wrapRef} className="relative px-2 pb-24 sm:px-4 md:pr-16">
          {width > 0 && months.map((b) => (
            <MonthSection key={b.month} month={b.month} count={b.count} items={byMonth.get(b.month)} width={width}
              need={need} root={scrollRoot} sel={sel} selecting={sel.size > 0} toggle={toggle} setMany={setMany} open={open} me={view === 'album' ? '' : me} />
          ))}
        </div>
      )}
      {months.length > 0 && <Scrubber months={months} wrap={wrapRef} width={width} />}
      {viewing && viewIndex >= 0 && (
        <Viewer view={view} albumId={albumId} items={flat} index={viewIndex} onIndex={(i) => setViewing(flat[i]?.id ?? null)}
          onClose={() => setViewing(null)} onChanged={refresh} />
      )}
    </div>
  )
}

type SectionProps = {
  month: string; count: number; items: TimelineAsset[] | undefined; width: number; need: (m: string) => void
  root: React.RefObject<HTMLElement | null>; sel: Set<string>; selecting: boolean
  toggle: (id: string, range: boolean) => void; setMany: (ids: string[], on: boolean) => void; open: (id: string) => void; me: string
}

function MonthSection({ month, count, items, width, need, root, sel, selecting, toggle, setMany, open, me }: SectionProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => { setNear(e!.isIntersecting); if (e!.isIntersecting) need(month) }, { root: root.current, rootMargin: '1500px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [month, need, root])

  const layout = useMemo(() => {
    if (!items) return null
    const target = rowTarget(width)
    const days: { day: string; items: TimelineAsset[]; top: number; boxes: Box[] }[] = []
    let y = MONTH_HEADER
    let cur: TimelineAsset[] = [], curDay = ''
    const close = () => {
      if (!cur.length) return
      const j = justify(cur.map((a) => aspectOf(a.width, a.height)), width, target, GAP)
      days.push({ day: curDay, items: cur, top: y, boxes: j.boxes })
      y += DAY_HEADER + j.height + 12
    }
    for (const a of items) {
      const d = a.takenAt.slice(0, 10)
      if (d !== curDay) { close(); cur = []; curDay = d }
      cur.push(a)
    }
    close()
    return { days, height: y + 8 }
  }, [items, width])

  const height = layout?.height ?? estimateHeight(count, width)
  return (
    <section ref={ref} data-month={month} className="relative" style={{ height, contain: 'layout size' }}>
      <h2 className="sticky top-0 z-10 flex h-14 items-center bg-white/85 text-lg font-semibold tracking-tight backdrop-blur dark:bg-zinc-950/85">{monthLabel(month)}</h2>
      {near && !layout && <div className="absolute inset-x-0 top-16 flex justify-center"><Loader2 className="size-5 animate-spin text-zinc-400" /></div>}
      {near && layout && layout.days.map((d) => {
        const all = d.items.every((a) => sel.has(a.id))
        return (
          <div key={d.day} className="absolute inset-x-0" style={{ top: d.top }}>
            <div className="group/day flex items-center gap-2 text-sm font-medium text-zinc-600 dark:text-zinc-300" style={{ height: DAY_HEADER }}>
              <button onClick={() => setMany(d.items.map((a) => a.id), !all)} aria-label="Select day"
                className={cx('flex size-5 items-center justify-center rounded-full border transition', all ? 'border-brand-600 bg-brand-600 text-white' : 'border-zinc-400 text-transparent opacity-0 group-hover/day:opacity-100', selecting && 'opacity-100')}>
                <Check className="size-3.5" strokeWidth={3} />
              </button>
              {dayLabel(d.day)}
            </div>
            <div className="relative">
              {d.items.map((a, i) => <Tile key={a.id} a={a} box={d.boxes[i]!} selected={sel.has(a.id)} selecting={selecting} toggle={toggle} open={open} partner={!!a.ownerId && !!me && a.ownerId !== me} />)}
            </div>
          </div>
        )
      })}
    </section>
  )
}

const Tile = memo(function Tile({ a, box, selected, selecting, toggle, open, partner }: { a: TimelineAsset; box: Box; selected: boolean; selecting: boolean; toggle: (id: string, range: boolean) => void; open: (id: string) => void; partner: boolean }) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const press = useRef<ReturnType<typeof setTimeout>>(undefined)
  const longPressed = useRef(false)
  const ph = placeholder(a.thumbhash)
  return (
    <div className="group absolute overflow-hidden bg-zinc-100 dark:bg-zinc-900" style={{ left: box.x, top: box.y, width: box.w, height: box.h, backgroundImage: ph ? `url(${ph})` : undefined, backgroundSize: 'cover' }}>
      <button
        className="absolute inset-0 block size-full cursor-pointer outline-none focus-visible:ring-4 focus-visible:ring-brand-500/60"
        onClick={(e) => { if (longPressed.current) { longPressed.current = false; return } selecting || e.shiftKey || e.ctrlKey || e.metaKey ? toggle(a.id, e.shiftKey) : open(a.id) }}
        onTouchStart={() => { press.current = setTimeout(() => { longPressed.current = true; toggle(a.id, false); navigator.vibrate?.(15) }, 450) }}
        onTouchEnd={() => clearTimeout(press.current)} onTouchMove={() => clearTimeout(press.current)}
        aria-label={`Photo from ${a.takenAt}`}
      >
        {a.status !== 'processing' && !failed && (
          <img src={thumbUrl(a.id, 'thumb', thumbVer(a))} alt="" loading="lazy" decoding="async" draggable={false}
            onLoad={() => setLoaded(true)} onError={() => setFailed(true)}
            className={cx('size-full object-cover transition duration-200', loaded ? 'opacity-100' : 'opacity-0', selected && 'scale-[.86] rounded-lg')} />
        )}
        {a.status === 'processing' && <span className="absolute inset-0 flex items-center justify-center"><Loader2 className="size-5 animate-spin text-white drop-shadow" /></span>}
        {(a.status === 'failed' || failed) && <span className="absolute inset-0 flex items-center justify-center text-zinc-400"><AlertTriangle className="size-5" /></span>}
        <span className={cx('pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/40 to-transparent opacity-0 transition group-hover:opacity-100', selecting && 'opacity-100')} />
        {a.type === 'video' && (
          <span className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-md bg-black/45 px-1.5 py-0.5 text-[11px] font-medium text-white">
            {duration(a.durationMs)}<Play className="size-3 fill-white" />
          </span>
        )}
        {a.livePhotoVideoId && <span title="Live Photo" className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-md bg-black/45 px-1.5 py-0.5 text-[11px] font-medium text-white"><Radio className="size-3" />LIVE</span>}
        {a.isFavorite && <Heart className="absolute bottom-1.5 left-1.5 size-4 fill-white text-white drop-shadow" />}
        {partner && <span title="From your Duo partner" className="absolute bottom-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-black/45 text-white"><Users className="size-3" /></span>}
      </button>
      <button onClick={(e) => { e.stopPropagation(); toggle(a.id, e.shiftKey) }} aria-label={selected ? 'Deselect' : 'Select'}
        className={cx('absolute left-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border-2 transition',
          selected ? 'border-brand-500 bg-brand-500 text-white opacity-100' : 'border-white/90 text-transparent opacity-0 hover:bg-white/30 group-hover:opacity-100', selecting && 'opacity-100')}>
        <Check className="size-4" strokeWidth={3} />
      </button>
    </div>
  )
})

/** Right-edge date scrubber: shows years, hover previews the month, drag to jump. */
function Scrubber({ months, wrap, width }: { months: { month: string; count: number }[]; wrap: React.RefObject<HTMLDivElement | null>; width: number }) {
  const root = useScrollRoot()
  const track = useRef<HTMLDivElement>(null)
  const [marks, setMarks] = useState<{ month: string; frac: number }[]>([])
  const [pos, setPos] = useState(0)
  const [hover, setHover] = useState<{ y: number; month: string } | null>(null)
  const dragging = useRef(false)

  const recompute = useCallback(() => {
    const r = root.current, w = wrap.current
    if (!r || !w) return
    const rt = r.getBoundingClientRect().top
    const H = r.scrollHeight
    setMarks([...w.querySelectorAll<HTMLElement>('[data-month]')].map((el) => ({ month: el.dataset.month!, frac: (el.getBoundingClientRect().top - rt + r.scrollTop) / H })))
    setPos(r.scrollTop / Math.max(1, H - r.clientHeight))
  }, [root, wrap])

  useEffect(() => {
    const r = root.current
    if (!r) return
    let raf = 0
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(recompute) }
    on()
    r.addEventListener('scroll', on, { passive: true })
    const ro = new ResizeObserver(on); if (wrap.current) ro.observe(wrap.current)
    return () => { r.removeEventListener('scroll', on); ro.disconnect(); cancelAnimationFrame(raf) }
  }, [root, wrap, recompute, months, width])

  const monthAt = (frac: number) => { let m = marks[0]?.month ?? ''; for (const k of marks) { if (k.frac <= frac + 0.0001) m = k.month; else break } return m }
  const jump = (clientY: number) => {
    const t = track.current, r = root.current
    if (!t || !r) return
    const b = t.getBoundingClientRect()
    const f = Math.min(1, Math.max(0, (clientY - b.top) / b.height))
    const m = monthAt(f)
    setHover({ y: clientY - b.top, month: m })
    if (dragging.current) r.scrollTop = f * (r.scrollHeight - r.clientHeight)
  }
  const years: { year: string; frac: number }[] = []
  let lastY = '', lastF = -1
  for (const k of marks) {
    const y = k.month.slice(0, 4)
    if (y !== lastY && k.frac - lastF > 0.03) { years.push({ year: y, frac: k.frac }); lastF = k.frac }
    lastY = y
  }
  if (months.length < 3) return null
  return (
    <div ref={track} className="fixed bottom-4 right-0 top-20 z-20 hidden w-14 cursor-row-resize select-none md:block"
      onPointerDown={(e) => { dragging.current = true; (e.target as HTMLElement).setPointerCapture(e.pointerId); jump(e.clientY) }}
      onPointerMove={(e) => jump(e.clientY)} onPointerUp={() => { dragging.current = false }} onPointerLeave={() => !dragging.current && setHover(null)}>
      {years.map((y) => (
        <span key={y.year} className="absolute right-2 text-[11px] font-medium text-zinc-500" style={{ top: `${y.frac * 100}%` }}>{y.year}</span>
      ))}
      <span className="absolute right-0 h-0.5 w-6 rounded bg-brand-500" style={{ top: `${pos * 100}%` }} />
      {hover && (
        <>
          <span className="absolute right-0 h-px w-10 bg-zinc-500" style={{ top: hover.y }} />
          <span className="absolute right-12 -translate-y-1/2 whitespace-nowrap rounded-md bg-zinc-900 px-2 py-1 text-xs text-white shadow-lg dark:bg-zinc-700" style={{ top: hover.y }}>{monthLabel(hover.month)}</span>
        </>
      )}
    </div>
  )
}
