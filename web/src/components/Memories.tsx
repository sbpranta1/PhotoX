import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Images, Pause, X } from 'lucide-react'
import { api, ok, thumbUrl, thumbVer, videoUrl, type S, type TimelineAsset } from '../api/client'
import { todayLocal } from '../pages/Explore'
import { Viewer } from './Viewer'
import { cx } from './ui'

type MemoryCard = S['MemoryCard']

/** How long one photo stays on screen in a story; videos run to the end. */
const PHOTO_MS = 5000

const useReducedMotion = () => {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const on = () => setReduced(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return reduced
}

// Scoped to the story overlay so the animations live next to the component
// that uses them (the progress bars and the slow Ken Burns drift).
const STORY_CSS = `
@keyframes px-story-fill { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@keyframes px-story-zoom { from { transform: scale(1) } to { transform: scale(1.09) } }
.px-story-fill { transform-origin: left; animation: px-story-fill linear forwards }
.px-story-zoom { animation: px-story-zoom 7s ease-out forwards }
`

/** The cover photo of a card, with the asset row so edits bust the cache. */
const coverOf = (c: MemoryCard) => c.items.find((x) => x.id === c.coverId) ?? c.items[0]!

/**
 * The photo of a memory card sits in a shaped window over the accent colour,
 * the way Google Photos cuts its memory covers. Paths are in objectBoundingBox
 * units and all end above the bottom third, which is the band the title gets.
 */
const SHAPES = [
  // A gentle two-hump wave.
  'M0,0 H1 V0.58 C0.82,0.74 0.66,0.54 0.46,0.64 C0.30,0.72 0.14,0.62 0,0.66 Z',
  // A domed top, like a window.
  'M0,0.30 C0.16,0.03 0.84,0.03 1,0.30 V0.68 H0 Z',
  // One big corner arc, top right.
  'M0,0 H0.40 C0.74,0.03 0.97,0.26 1,0.60 V0.68 H0 Z',
  // A speech bubble whose tail points at the title.
  'M0.10,0.04 H0.90 C0.95,0.04 0.98,0.08 0.98,0.13 V0.52 C0.98,0.57 0.95,0.61 0.90,0.61 H0.46 L0.40,0.73 L0.33,0.61 H0.10 C0.05,0.61 0.02,0.57 0.02,0.52 V0.13 C0.02,0.08 0.05,0.04 0.10,0.04 Z',
  // A lopsided blob, like a torn-out print.
  'M0,0.06 C0.28,-0.03 0.72,0.02 1,0 V0.54 C0.76,0.70 0.54,0.56 0.30,0.64 C0.18,0.68 0.07,0.64 0,0.58 Z',
]

/** Same card, same shape, every render: a small hash over the card id. */
const shapeOf = (id: string) => {
  let h = 5381
  for (let i = 0; i < id.length; i++) h = ((h * 33) ^ id.charCodeAt(i)) >>> 0
  return h % SHAPES.length
}

/** Darkened accent, so white title text keeps its contrast on every colour. */
const cardBg = (accent: string) => `color-mix(in srgb, ${accent} 68%, #000)`

function ShapeDefs() {
  return (
    <svg aria-hidden className="pointer-events-none absolute size-0" focusable="false">
      <defs>
        {SHAPES.map((d, i) => (
          <clipPath key={i} id={`px-memshape-${i}`} clipPathUnits="objectBoundingBox"><path d={d} /></clipPath>
        ))}
      </defs>
    </svg>
  )
}

/**
 * The memories carousel above the timeline: tall cards that open a
 * full-screen story. Renders nothing while there is nothing to look back on.
 */
export function MemoriesStrip() {
  const qc = useQueryClient()
  const date = todayLocal()
  const q = useQuery({
    queryKey: ['memories', 'feed', date],
    queryFn: () => ok(api.GET('/api/memories/feed', { params: { query: { date } } })),
    staleTime: 10 * 60_000,
  })
  const cards = q.data ?? []
  const [story, setStory] = useState<string | null>(null)
  const [viewing, setViewing] = useState<{ items: TimelineAsset[]; index: number } | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const [arrows, setArrows] = useState({ left: false, right: false })

  const measure = useCallback(() => {
    const el = strip.current
    if (!el) return
    setArrows({ left: el.scrollLeft > 8, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 8 })
  }, [])
  useEffect(() => { measure() }, [measure, cards.length])

  const open = story ? cards.find((c) => c.id === story) : null
  const changed = () => { qc.invalidateQueries({ queryKey: ['memories'] }); qc.invalidateQueries({ queryKey: ['timeline'] }) }
  if (!cards.length) return null

  const nudge = (dir: 1 | -1) => strip.current?.scrollBy({ left: dir * Math.max(240, (strip.current?.clientWidth ?? 0) * 0.8), behavior: 'smooth' })

  return (
    // The year scrubber is fixed over the right edge from md up, so the strip
    // ends before it instead of being drawn under the year labels.
    <div className="relative pt-4 md:pr-16">
      <ShapeDefs />
      <div ref={strip} onScroll={measure} className="no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 sm:px-6">
        {cards.map((c) => {
          const cover = coverOf(c)
          return (
            <button key={c.id} onClick={() => setStory(c.id)} style={{ background: cardBg(c.accent) }}
              className="group relative aspect-[3/4] w-40 shrink-0 snap-center overflow-hidden rounded-3xl text-left shadow-sm transition hover:shadow-lg sm:w-48">
              <span className="absolute inset-0 block" style={{ clipPath: `url(#px-memshape-${shapeOf(c.id)})` }}>
                <img src={thumbUrl(cover.id, 'preview', thumbVer(cover))} alt="" loading="lazy"
                  className="size-full object-cover transition duration-500 group-hover:scale-[1.06]" />
                <span className="absolute inset-x-0 bottom-0 block h-1/3 bg-gradient-to-t from-black/50 to-transparent" />
              </span>
              <span className="absolute inset-x-2 bottom-4 text-center text-white">
                <span className="block text-balance text-lg font-bold leading-tight drop-shadow sm:text-xl">{c.title}</span>
                <span className="mt-0.5 block truncate text-xs text-white/85">{c.subtitle}</span>
              </span>
            </button>
          )
        })}
      </div>
      {(['left', 'right'] as const).map((side) => arrows[side] && (
        <button key={side} onClick={() => nudge(side === 'left' ? -1 : 1)} aria-label={side === 'left' ? 'Scroll back' : 'Scroll forward'}
          className={cx('absolute top-1/2 hidden size-9 -translate-y-1/2 place-items-center rounded-full bg-white/90 shadow-md ring-1 ring-black/5 transition hover:bg-white sm:grid dark:bg-zinc-800/90 dark:ring-white/10 dark:hover:bg-zinc-800',
            side === 'left' ? 'left-2' : 'right-2')}>
          {side === 'left' ? <ChevronLeft className="size-5" /> : <ChevronRight className="size-5" />}
        </button>
      ))}
      {open && (
        <Story card={open} onClose={() => setStory(null)}
          onOpenAsset={(index) => { setStory(null); setViewing({ items: open.items, index }) }} />
      )}
      {viewing && (
        <Viewer view="timeline" items={viewing.items} index={viewing.index} onIndex={(i) => setViewing({ ...viewing, index: i })}
          onClose={() => setViewing(null)} onChanged={changed} />
      )}
    </div>
  )
}

/**
 * One memory as a full-screen story: segmented progress at the top, photos
 * for five seconds each, videos to their end, tap sides to step, hold to
 * pause, swipe or Esc to leave.
 */
function Story({ card, onClose, onOpenAsset }: { card: MemoryCard; onClose: () => void; onOpenAsset: (index: number) => void }) {
  const items = card.items
  const [i, setI] = useState(0)
  const [paused, setPaused] = useState(false)
  // Bumped on every resume so the progress bar and the timer restart together.
  const [run, setRun] = useState(0)
  const reduced = useReducedMotion()
  const item = items[i]!
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined)
  const held = useRef(false)
  const down = useRef<{ x: number; y: number } | null>(null)

  const next = useCallback(() => setI((n) => (n + 1 < items.length ? n + 1 : (onClose(), n))), [items.length, onClose])
  const prev = useCallback(() => setI((n) => Math.max(0, n - 1)), [])

  const ms = item.type === 'video' ? Math.max(1000, item.durationMs ?? PHOTO_MS) : PHOTO_MS
  useEffect(() => {
    if (paused || item.type === 'video') return
    const t = setTimeout(next, ms)
    return () => clearTimeout(t)
  }, [i, paused, run, ms, item.type, next])

  useEffect(() => {
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = '' }
  }, [])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft') prev()
      else if (e.key === 'ArrowRight') next()
      else if (e.key === ' ') { e.preventDefault(); setPaused((p) => { if (p) setRun((r) => r + 1); return !p }) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [next, prev, onClose])
  // Keep the next photo warm so a step never shows an empty frame.
  useEffect(() => {
    const n = items[i + 1]
    if (n && n.type === 'image') { const img = new Image(); img.src = thumbUrl(n.id, 'preview', thumbVer(n)) }
  }, [i, items])

  const release = () => {
    clearTimeout(hold.current)
    if (held.current) { held.current = false; setPaused(false); setRun((r) => r + 1) }
  }
  const onDown = (e: React.PointerEvent) => {
    down.current = { x: e.clientX, y: e.clientY }
    hold.current = setTimeout(() => { held.current = true; setPaused(true) }, 220)
  }
  const onUp = (e: React.PointerEvent) => {
    const from = down.current
    down.current = null
    const wasHeld = held.current
    release()
    if (!from) return
    const dx = e.clientX - from.x, dy = e.clientY - from.y
    if (Math.abs(dy) > 90 && Math.abs(dy) > Math.abs(dx)) return onClose()
    if (wasHeld || Math.abs(dx) > 40) { if (Math.abs(dx) > 40) (dx > 0 ? prev() : next()); return }
    const el = e.currentTarget as HTMLElement
    const x = (e.clientX - el.getBoundingClientRect().left) / el.clientWidth
    x < 0.33 ? prev() : next()
  }

  const fill = useMemo(() => ({ animationDuration: `${ms}ms`, animationPlayState: paused ? 'paused' : 'running' } as const), [ms, paused])

  return createPortal(
    <div className="fixed inset-0 z-[80] select-none bg-black text-white">
      <style>{STORY_CSS}</style>
      <div className="absolute inset-0 touch-none" onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={release} onContextMenu={(e) => e.preventDefault()}>
        {/* The letterbox bars get a blurred, darkened copy of the same photo. */}
        <img key={`bg:${item.id}`} src={thumbUrl(item.id, 'preview', thumbVer(item))} alt="" aria-hidden
          className="absolute inset-0 size-full scale-125 object-cover blur-2xl brightness-50" />
        {item.type === 'video' ? (
          <video key={`${item.id}:${run}`} src={videoUrl(item.id)} poster={thumbUrl(item.id, 'preview', thumbVer(item))} autoPlay muted playsInline
            onEnded={next} className="relative size-full object-contain"
            ref={(v) => { if (v) paused ? v.pause() : v.play().catch(() => {}) }} />
        ) : (
          <img key={`${item.id}:${run}`} src={thumbUrl(item.id, 'preview', thumbVer(item))} alt=""
            className={cx('relative size-full object-contain', !reduced && !paused && 'px-story-zoom')} />
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent px-3 pb-10 pt-3">
        <div className="flex gap-1">
          {items.map((x, n) => (
            <span key={x.id} className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/30">
              <span className={cx('block h-full bg-white', n === i && !reduced && 'px-story-fill')}
                style={n < i ? { transform: 'scaleX(1)', transformOrigin: 'left' } : n === i ? (reduced ? { transform: 'scaleX(1)', transformOrigin: 'left' } : fill) : { transform: 'scaleX(0)', transformOrigin: 'left' }} />
            </span>
          ))}
        </div>
        <div className="mt-3 flex items-start gap-3">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base font-bold" style={{ textShadow: '0 1px 8px rgba(0,0,0,.6)' }}>{card.title}</span>
            <span className="block truncate text-xs text-white/75">{card.subtitle}</span>
          </span>
          {paused && <Pause className="mt-1 size-4 shrink-0 text-white/70" />}
        </div>
      </div>

      <button onClick={onClose} aria-label="Close (Esc)" className="absolute right-3 top-3 z-10 rounded-full bg-black/40 p-2 transition hover:bg-black/60">
        <X className="size-5" />
      </button>
      <button onClick={() => onOpenAsset(i)}
        className="absolute inset-x-0 bottom-0 z-10 mx-auto mb-6 flex w-fit items-center gap-2 rounded-full bg-white/15 px-4 py-2 text-sm font-medium backdrop-blur transition hover:bg-white/25">
        <Images className="size-4" />Open in viewer
      </button>
    </div>,
    document.body,
  )
}
