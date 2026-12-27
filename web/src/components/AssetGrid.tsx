import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Heart, Play, Radio } from 'lucide-react'
import { thumbUrl, thumbVer, type TimelineAsset } from '../api/client'
import { aspectOf, justify, rowTarget } from '../lib/layout'
import { duration } from '../lib/format'
import { placeholder } from '../lib/thumbhash'
import { cx } from './ui'

type GridItem = Pick<TimelineAsset, 'id' | 'type' | 'width' | 'height' | 'durationMs' | 'thumbhash' | 'isFavorite' | 'status'>
  & { editedAt?: string | null; livePhotoVideoId?: string | null }

/** Justified grid for a flat list (search results, shared links). Click opens; optional checkbox selection. */
export function AssetGrid<T extends GridItem>({ items, onOpen, src, sel, onToggle, target }: {
  items: T[]; onOpen: (index: number) => void; src?: (a: T) => string
  sel?: Set<string>; onToggle?: (id: string) => void; target?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e!.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const layout = useMemo(() => (width ? justify(items.map((a) => aspectOf(a.width, a.height)), width, target ?? rowTarget(width), 4) : null), [items, width, target])
  const selecting = !!sel && sel.size > 0
  return (
    <div ref={ref} className="relative w-full" style={{ height: layout?.height ?? 200 }}>
      {layout && items.map((a, i) => (
        <GridTile key={a.id} a={a} box={layout.boxes[i]!} url={src ? src(a) : thumbUrl(a.id, 'thumb', thumbVer(a))}
          selected={!!sel?.has(a.id)} selecting={selecting} onOpen={() => onOpen(i)} onToggle={onToggle && (() => onToggle(a.id))} />
      ))}
    </div>
  )
}

const GridTile = memo(function GridTile({ a, box, url, selected, selecting, onOpen, onToggle }: {
  a: GridItem; box: { x: number; y: number; w: number; h: number }; url: string; selected: boolean; selecting: boolean; onOpen: () => void; onToggle?: () => void
}) {
  const [loaded, setLoaded] = useState(false)
  const ph = placeholder(a.thumbhash)
  return (
    <div className="group absolute overflow-hidden bg-zinc-100 dark:bg-zinc-900" style={{ left: box.x, top: box.y, width: box.w, height: box.h, backgroundImage: ph ? `url(${ph})` : undefined, backgroundSize: 'cover' }}>
      <button className="absolute inset-0 block size-full outline-none focus-visible:ring-4 focus-visible:ring-brand-500/60"
        onClick={(e) => (onToggle && (selecting || e.shiftKey || e.ctrlKey || e.metaKey) ? onToggle() : onOpen())}>
        <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onLoad={() => setLoaded(true)}
          className={cx('size-full object-cover transition duration-200', loaded ? 'opacity-100' : 'opacity-0', selected && 'scale-[.86] rounded-lg')} />
        {a.type === 'video' && (
          <span className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-md bg-black/45 px-1.5 py-0.5 text-[11px] font-medium text-white">{duration(a.durationMs)}<Play className="size-3 fill-white" /></span>
        )}
        {a.livePhotoVideoId && <span title="Live Photo" className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-md bg-black/45 px-1.5 py-0.5 text-[11px] font-medium text-white"><Radio className="size-3" />LIVE</span>}
        {a.isFavorite && <Heart className="absolute bottom-1.5 left-1.5 size-4 fill-white text-white drop-shadow" />}
      </button>
      {onToggle && (
        <button onClick={(e) => { e.stopPropagation(); onToggle() }} aria-label={selected ? 'Deselect' : 'Select'}
          className={cx('absolute left-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border-2 transition',
            selected ? 'border-brand-500 bg-brand-500 text-white opacity-100' : 'border-white/90 text-transparent opacity-0 hover:bg-white/30 group-hover:opacity-100', selecting && 'opacity-100')}>
          <Check className="size-4" strokeWidth={3} />
        </button>
      )}
    </div>
  )
})
