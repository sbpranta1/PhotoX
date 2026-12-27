import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import {
  Crop, Download, FlipHorizontal2, FlipVertical2, Redo2, RotateCcw, RotateCw, SlidersHorizontal, Sparkles, Undo2, Wand2, X,
} from 'lucide-react'
import { api, editedUrl, ok, type AssetDetail, type Edits } from '../api/client'
import { useToast, useToastAbove, errMsg } from '../lib/toast'
import { Button, confirm, cx, Spinner } from './ui'
import { paintThumb, useEditPreview, useThumbSource } from '../lib/editPreview'
import {
  ADJUST_KEYS, ADJUST_LABELS, FILTER_PRESETS, NEUTRAL_EDITS, isIdentityEdits, straightenScale, type AdjustKey,
} from '../lib/editmath'

type E = NonNullable<Edits>
type Rect = { x: number; y: number; w: number; h: number }
type Tab = 'suggest' | 'crop' | 'adjust' | 'filters'
type Filter = E['filter']

const NONE = NEUTRAL_EDITS as E
/** Looks offered as one-tap chips on the Suggestions tab. */
const QUICK_LOOKS: Filter[] = ['vivid', 'dramatic', 'driftwood', 'harbor', 'marigold', 'mono']
const ASPECTS: { id: string; label: string; r: number | 'orig' | null }[] = [
  { id: 'free', label: 'Free', r: null }, { id: 'orig', label: 'Original', r: 'orig' }, { id: '1', label: 'Square', r: 1 },
  { id: '43', label: '4:3', r: 4 / 3 }, { id: '34', label: '3:4', r: 3 / 4 }, { id: '169', label: '16:9', r: 16 / 9 }, { id: '916', label: '9:16', r: 9 / 16 },
]
const MIN = 0.05
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const isIdentity = (e: E) => isIdentityEdits(e)
const changed = (e: E, k: AdjustKey) => e[k] !== NONE[k]

/** Rotate the crop rectangle with the picture (clockwise quarter turn of what you see). */
const turnCrop = (c: Rect | null): Rect | null => (c ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : null)
const mirrorCrop = (c: Rect | null): Rect | null => (c ? { ...c, x: 1 - c.x - c.w } : null)
const flipCropV = (c: Rect | null): Rect | null => (c ? { ...c, y: 1 - c.y - c.h } : null)

/** Biggest centred rectangle of pixel ratio r inside a picture of RW x RH, as fractions. */
function fitAspect(r: number, RW: number, RH: number): Rect {
  let w = 1, h = (RW / r) / RH
  if (h > 1) { h = 1; w = (RH * r) / RW }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h }
}

/**
 * The live preview: a canvas holding the colour-processed picture, placed under the
 * geometry (quarter turn, straighten with its auto-zoom, mirrors, crop) as a CSS
 * transform, so moving a slider never re-runs the geometry.
 */
function Picture({ src, e, crop, boxW, boxH, compare, onNatural }: {
  src: string; e: E; crop: Rect | null; boxW: number; boxH: number; compare: boolean; onNatural: (w: number, h: number) => void
}) {
  const colour = compare ? NONE : e
  const { canvasRef, natural } = useEditPreview(src, colour)
  useEffect(() => { if (natural) onNatural(natural.w, natural.h) }, [natural?.w, natural?.h]) // eslint-disable-line
  const turned = !compare && (e.rotate === 90 || e.rotate === 270)
  const c = crop ?? { x: 0, y: 0, w: 1, h: 1 }
  const fw = boxW / c.w, fh = boxH / c.h // the visible (straightened) picture at this scale
  const zoom = compare ? 1 : straightenScale(turned ? (natural?.h ?? 1) : (natural?.w ?? 1), turned ? (natural?.w ?? 1) : (natural?.h ?? 1), e.straighten)
  const iw = (turned ? fh : fw) / zoom, ih = (turned ? fw : fh) / zoom
  // Same order as the server: quarter turn, then the mirrors, then the straighten angle
  // on top. Written as two rotations so the mirrors never flip the angle's sign.
  const mirror = compare ? '' : `${e.flipH ? 'scaleX(-1) ' : ''}${e.flipV ? 'scaleY(-1) ' : ''}`
  const spin = compare ? '' : `rotate(${e.straighten}deg) `
  return (
    <div className="relative overflow-hidden" style={{ width: boxW, height: boxH }}>
      <div className="absolute" style={{ width: fw, height: fh, left: -c.x * fw, top: -c.y * fh }}>
        <canvas ref={canvasRef} className="absolute left-1/2 top-1/2 max-w-none select-none"
          style={{ width: iw, height: ih, transform: `translate(-50%, -50%) ${spin}${mirror}rotate(${compare ? 0 : e.rotate}deg)` }} />
      </div>
      {!natural && <div className="absolute inset-0 flex items-center justify-center"><Spinner className="text-white/70" /></div>}
    </div>
  )
}

export function Editor({ asset, onClose, onSaved }: { asset: AssetDetail; onClose: () => void; onSaved: (a: unknown) => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const start: E = useMemo(() => ({ ...NONE, ...(asset.edits ?? {}) }), [asset.id]) // eslint-disable-line
  // Undo/redo stack. A run of changes to the same slider collapses into one step.
  // Stack, cursor and coalescing key live in one state value and every change is computed
  // from the previous one: with them split, the key was read back after it had already been
  // overwritten, which collapsed unrelated steps and left redo pointing at nothing.
  const [h, setH] = useState<{ hist: E[]; at: number; key: string | null }>({ hist: [start], at: 0, key: null })
  const { hist, at } = h
  const e = hist[at]!
  const [tab, setTab] = useState<Tab>('suggest')
  const [tool, setTool] = useState<AdjustKey>('exposure')
  const [aspect, setAspect] = useState('free')
  const [saving, setSaving] = useState(false)
  const [enhancing, setEnhancing] = useState(false)
  const [compare, setCompare] = useState(false)
  const [nat, setNat] = useState({ w: asset.originalWidth ?? asset.width ?? 0, h: asset.originalHeight ?? asset.height ?? 0 })
  const src = `/api/assets/${asset.id}/thumbnail?size=preview&original=1`
  // The look strips paint from one small decode of the same source as the preview.
  const thumbSource = useThumbSource(src)
  useToastAbove(true)
  const turned = e.rotate === 90 || e.rotate === 270
  const QW = (turned ? nat.h : nat.w) || 1, QH = (turned ? nat.w : nat.h) || 1
  const zoom = straightenScale(QW, QH, e.straighten)
  const RW = QW * zoom, RH = QH * zoom
  const dirty = JSON.stringify(e) !== JSON.stringify(start)

  const set = (p: Partial<E>, key?: string) => setH((s) => {
    const next = { ...s.hist[s.at]!, ...p }
    const base = s.hist.slice(0, s.at + 1)
    // Same slider as last time: replace the top of the stack instead of growing it.
    const stack = key && key === s.key && base.length > 1 ? [...base.slice(0, -1), next] : [...base, next]
    return { hist: stack, at: stack.length - 1, key: key ?? null }
  })
  const reset = (next: E) => setH((s) => ({ hist: [...s.hist.slice(0, s.at + 1), next], at: s.at + 1, key: null }))
  const undo = () => setH((s) => (s.at > 0 ? { ...s, at: s.at - 1, key: null } : s))
  const redo = () => setH((s) => (s.at < s.hist.length - 1 ? { ...s, at: s.at + 1, key: null } : s))

  // Measure the free area so the picture can be fitted in pixels (needed for the rotate maths).
  const area = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const ro = new ResizeObserver(([x]) => setRoom({ w: Math.floor(x!.contentRect.width), h: Math.floor(x!.contentRect.height) }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const fit = (aw: number, ah: number) => {
    const s = Math.min(room.w / aw, room.h / ah)
    return s > 0 && isFinite(s) ? { w: Math.floor(aw * s), h: Math.floor(ah * s) } : { w: 0, h: 0 }
  }
  const cropping = tab === 'crop'
  const shownCrop = cropping || compare ? null : e.crop
  const box = compare ? fit(nat.w || 1, nat.h || 1) : shownCrop ? fit(shownCrop.w * RW, shownCrop.h * RH) : fit(RW, RH)

  const rotate = (dir: 1 | -1) => {
    // With a mirror applied the stored rotation runs the other way, so turn what the user sees.
    const step = (e.flipH !== e.flipV ? -dir : dir) * 90
    const r = (((e.rotate + step) % 360) + 360) % 360 as E['rotate']
    let c = e.crop
    if (dir === 1) c = turnCrop(c)
    else c = turnCrop(turnCrop(turnCrop(c)))
    set({ rotate: r, crop: c })
  }
  const ratio = (id: string) => { const a = ASPECTS.find((x) => x.id === id)?.r; return a === 'orig' ? nat.w / Math.max(1, nat.h) : a ?? null }
  const pickAspect = (id: string) => {
    setAspect(id)
    const r = ratio(id)
    set({ crop: r ? fitAspect(r, RW, RH) : e.crop })
  }

  const enhance = async () => {
    setEnhancing(true)
    try {
      const s = await ok(api.GET('/api/assets/{id}/enhance', { params: { path: { id: asset.id } } }))
      const patch = { ...Object.fromEntries(ADJUST_KEYS.map((k) => [k, 0])), ...s } as Partial<E>
      set(patch, 'enhance')
      toast(Object.keys(s ?? {}).length ? 'Enhanced. Every slider it moved is yours to tweak.' : 'This photo already looks balanced.', 'success')
    } catch (err) { toast(errMsg(err), 'error') } finally { setEnhancing(false) }
  }

  const save = async () => {
    setSaving(true)
    try {
      const r = isIdentity(e)
        ? await ok(api.DELETE('/api/assets/{id}/edits', { params: { path: { id: asset.id } } }))
        : await ok(api.PUT('/api/assets/{id}/edits', { params: { path: { id: asset.id } }, body: e }))
      for (const k of ['asset', 'timeline', 'memories', 'search', 'albums']) qc.invalidateQueries({ queryKey: [k] })
      toast(isIdentity(e) ? 'Back to the original' : 'Saved. The original file is kept unchanged.', 'success')
      onSaved(r)
      onClose()
    } catch (err) { toast(errMsg(err), 'error') } finally { setSaving(false) }
  }
  const close = async () => {
    if (dirty && !(await confirm({ title: 'Discard changes?', body: 'Your edits to this photo will not be saved.', confirm: 'Discard', danger: true }))) return
    onClose()
  }
  useEffect(() => {
    const k = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); close() }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); ev.stopPropagation(); ev.shiftKey ? redo() : undo() }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  })

  const hold = { onPointerDown: () => setCompare(true), onPointerUp: () => setCompare(false), onPointerLeave: () => setCompare(false) }

  return createPortal(
    <div className="fixed inset-0 z-[75] flex flex-col bg-zinc-950 text-white">
      <div className="flex h-14 shrink-0 items-center gap-1 px-2">
        <button aria-label="Close editor" title="Close (Esc)" onClick={close} className="rounded-full p-2 hover:bg-white/10"><X className="size-5" /></button>
        <span className="flex-1 text-base font-medium">Edit</span>
        <Tool label="Undo (Ctrl+Z)" icon={Undo2} onClick={undo} disabled={at === 0} />
        <Tool label="Redo (Ctrl+Shift+Z)" icon={Redo2} onClick={redo} disabled={at >= hist.length - 1} />
        <button {...hold} disabled={isIdentity(e)} title="Hold to compare with the original"
          className="rounded-full px-3 py-2 text-sm text-white/80 hover:bg-white/10 disabled:opacity-40">Compare</button>
        {asset.edits && <a href={editedUrl(asset.id)} download className="hidden items-center gap-1.5 rounded-full px-3 py-2 text-sm hover:bg-white/10 sm:flex"><Download className="size-4" />Download edited</a>}
        <Button variant="ghost" className="text-white hover:bg-white/10" disabled={isIdentity(e)} onClick={() => { reset(NONE); setAspect('free') }}>Revert to original</Button>
        <Button variant="primary" loading={saving} disabled={!dirty} onClick={save}>Save</Button>
      </div>

      <div ref={area} className="relative mx-4 min-h-0 flex-1">
        {room.w > 0 && (
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ width: box.w, height: box.h }}>
            <Picture src={src} e={e} crop={shownCrop} boxW={box.w} boxH={box.h} compare={compare} onNatural={(w, h) => setNat({ w, h })} />
            {cropping && !compare && <CropBox rect={e.crop ?? { x: 0, y: 0, w: 1, h: 1 }} ratio={ratio(aspect)} RW={RW} RH={RH} boxW={box.w} boxH={box.h}
              onChange={(c) => set({ crop: c.w > 0.999 && c.h > 0.999 ? null : c }, 'crop')} />}
            {compare && <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-xs">Original</span>}
          </div>
        )}
      </div>

      <div className="shrink-0 px-4 pb-4 pt-3">
        <div className="mx-auto max-w-3xl">
          <div className="min-h-32">
            {tab === 'suggest' && <SuggestTab thumbSource={thumbSource} e={e} busy={enhancing} onEnhance={enhance} onPick={(f) => set({ filter: f, filterStrength: 100 }, `filter:${f}`)} />}
            {tab === 'crop' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-center gap-1">
                  <Tool label="Rotate left" icon={RotateCcw} onClick={() => rotate(-1)} />
                  <Tool label="Rotate right" icon={RotateCw} onClick={() => rotate(1)} />
                  <Tool label="Mirror left-right" icon={FlipHorizontal2} active={e.flipH} onClick={() => set({ flipH: !e.flipH, crop: mirrorCrop(e.crop) })} />
                  <Tool label="Mirror top-bottom" icon={FlipVertical2} active={e.flipV} onClick={() => set({ flipV: !e.flipV, crop: flipCropV(e.crop) })} />
                  <span className="mx-2 h-6 w-px bg-white/15" />
                  <button className="rounded-full px-3 py-1.5 text-sm text-white/80 hover:bg-white/10"
                    onClick={() => { set({ crop: null, straighten: 0 }); setAspect('free') }}>Reset crop</button>
                </div>
                <Slider label="Straighten" value={e.straighten} min={-45} max={45} step={0.1} suffix="°"
                  onChange={(v) => set({ straighten: v }, 'straighten')} onReset={() => set({ straighten: 0 })} />
                <div className="no-scrollbar flex justify-center gap-1 overflow-x-auto">
                  {ASPECTS.map((a) => (
                    <button key={a.id} onClick={() => pickAspect(a.id)} className={cx('shrink-0 rounded-full px-3 py-1.5 text-sm transition', aspect === a.id ? 'bg-white text-zinc-900' : 'text-white/80 hover:bg-white/10')}>{a.label}</button>
                  ))}
                </div>
              </div>
            )}
            {tab === 'adjust' && (
              <div className="space-y-3">
                <div className="no-scrollbar flex gap-1 overflow-x-auto pb-1">
                  {ADJUST_KEYS.map((k) => (
                    <button key={k} onClick={() => setTool(k)} onDoubleClick={() => set({ [k]: 0 } as Partial<E>)}
                      title={`${ADJUST_LABELS[k]} (double-click to reset)`}
                      className={cx('relative shrink-0 rounded-full px-3 py-1.5 text-sm transition', tool === k ? 'bg-white text-zinc-900' : 'text-white/80 hover:bg-white/10')}>
                      {ADJUST_LABELS[k]}
                      {changed(e, k) && <span className={cx('absolute right-1 top-1 size-1.5 rounded-full', tool === k ? 'bg-zinc-900' : 'bg-brand-400')} />}
                    </button>
                  ))}
                </div>
                <Slider label={ADJUST_LABELS[tool]} value={e[tool]} onChange={(v) => set({ [tool]: v } as Partial<E>, tool)} onReset={() => set({ [tool]: 0 } as Partial<E>)} />
                <button className="mx-auto block rounded-full px-3 py-1 text-xs text-white/60 hover:bg-white/10"
                  onClick={() => reset({ ...e, ...Object.fromEntries(ADJUST_KEYS.map((k) => [k, 0])) } as E)}>Reset all adjustments</button>
              </div>
            )}
            {tab === 'filters' && (
              <div className="space-y-3">
                <FilterStrip thumbSource={thumbSource} e={e} onPick={(f) => set({ filter: f }, `filter:${f}`)} />
                <Slider label="Strength" value={e.filterStrength} min={0} max={100} disabled={e.filter === 'none'}
                  onChange={(v) => set({ filterStrength: v }, 'filterStrength')} onReset={() => set({ filterStrength: 100 })} />
              </div>
            )}
          </div>
          <div className="mt-3 flex justify-center gap-1 border-t border-white/10 pt-3">
            <TabBtn icon={Wand2} label="Suggestions" active={tab === 'suggest'} onClick={() => setTab('suggest')} />
            <TabBtn icon={Crop} label="Crop & rotate" active={tab === 'crop'} onClick={() => setTab('crop')} />
            <TabBtn icon={SlidersHorizontal} label="Adjust" active={tab === 'adjust'} onClick={() => setTab('adjust')} />
            <TabBtn icon={Sparkles} label="Filters" active={tab === 'filters'} onClick={() => setTab('filters')} />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Enhance plus a handful of looks, the "just make it better" tab. */
function SuggestTab({ thumbSource, e, busy, onEnhance, onPick }: { thumbSource: ImageData | null; e: E; busy: boolean; onEnhance: () => void; onPick: (f: Filter) => void }) {
  const looks = FILTER_PRESETS.filter((f) => QUICK_LOOKS.includes(f.id as Filter))
  return (
    <div className="space-y-3">
      <div className="flex justify-center">
        <Button variant="primary" loading={busy} onClick={onEnhance}><Wand2 className="size-4" />Enhance</Button>
      </div>
      <p className="text-center text-xs text-white/50">Enhance reads this photo's histogram and sets ordinary sliders. No AI, nothing leaves your server.</p>
      <div className="no-scrollbar flex justify-center gap-3 overflow-x-auto pb-1">
        {looks.map((f) => (
          <button key={f.id} onClick={() => onPick(f.id as Filter)} className="shrink-0 text-center">
            <span className={cx('block size-16 overflow-hidden rounded-xl bg-white/5 ring-2 transition', e.filter === f.id ? 'ring-brand-400' : 'ring-transparent')}>
              <FilterThumb source={thumbSource} filter={f.id} strength={e.filter === f.id ? e.filterStrength : 100} />
            </span>
            <span className={cx('mt-1 block text-xs', e.filter === f.id ? 'text-white' : 'text-white/70')}>{f.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** Filter thumbnails, each painted with the real pipeline so the strip cannot lie. */
function FilterStrip({ thumbSource, e, onPick }: { thumbSource: ImageData | null; e: E; onPick: (f: Filter) => void }) {
  return (
    <div className="no-scrollbar flex gap-3 overflow-x-auto pb-1">
      {FILTER_PRESETS.map((f) => (
        <button key={f.id} onClick={() => onPick(f.id as Filter)} className="shrink-0 text-center">
          <span className={cx('block size-16 overflow-hidden rounded-xl bg-white/5 ring-2 transition', e.filter === f.id ? 'ring-brand-400' : 'ring-transparent')}>
            <FilterThumb source={thumbSource} filter={f.id} strength={e.filter === f.id ? e.filterStrength : 100} />
          </span>
          <span className={cx('mt-1 block max-w-16 truncate text-xs', e.filter === f.id ? 'text-white' : 'text-white/70')}>{f.label}</span>
        </button>
      ))}
    </div>
  )
}

function FilterThumb({ source, filter, strength }: { source: ImageData | null; filter: string; strength: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => { if (source && ref.current) paintThumb(ref.current, source, { filter, filterStrength: strength }) }, [source, filter, strength])
  return <canvas ref={ref} className="size-full object-cover" />
}

/** Draggable crop rectangle. Drag inside to move, drag a corner to resize (keeps the chosen aspect). */
function CropBox({ rect, ratio, RW, RH, boxW, boxH, onChange }: { rect: Rect; ratio: number | null; RW: number; RH: number; boxW: number; boxH: number; onChange: (r: Rect) => void }) {
  const drag = useRef<{ mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'; sx: number; sy: number; r: Rect } | null>(null)
  const down = (mode: NonNullable<typeof drag.current>['mode']) => (ev: React.PointerEvent) => {
    ev.stopPropagation(); ev.preventDefault()
    ;(ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId)
    drag.current = { mode, sx: ev.clientX, sy: ev.clientY, r: rect }
  }
  const move = (ev: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = (ev.clientX - d.sx) / boxW, dy = (ev.clientY - d.sy) / boxH
    const r = d.r
    if (d.mode === 'move') { onChange({ ...r, x: clamp(r.x + dx, 0, 1 - r.w), y: clamp(r.y + dy, 0, 1 - r.h) }); return }
    const west = d.mode === 'nw' || d.mode === 'sw', north = d.mode === 'nw' || d.mode === 'ne'
    const right = r.x + r.w, bottom = r.y + r.h
    let w = clamp(west ? r.w - dx : r.w + dx, MIN, west ? right : 1 - r.x)
    let h = clamp(north ? r.h - dy : r.h + dy, MIN, north ? bottom : 1 - r.y)
    if (ratio) {
      // Pixel aspect w*RW / (h*RH) = ratio; follow the width, then shrink both if the height runs out.
      h = (w * RW) / (RH * ratio)
      const maxH = north ? bottom : 1 - r.y
      if (h > maxH) { h = maxH; w = (h * RH * ratio) / RW }
      if (h < MIN) { h = MIN; w = (h * RH * ratio) / RW }
    }
    onChange({ x: west ? right - w : r.x, y: north ? bottom - h : r.y, w, h })
  }
  const up = () => { drag.current = null }
  const H = ({ m, cls }: { m: 'nw' | 'ne' | 'sw' | 'se'; cls: string }) => (
    <span onPointerDown={down(m)} className={cx('absolute size-6 touch-none', cls)}>
      <span className={cx('absolute size-4 border-white', m === 'nw' && 'left-1 top-1 border-l-[3px] border-t-[3px]', m === 'ne' && 'right-1 top-1 border-r-[3px] border-t-[3px]', m === 'sw' && 'bottom-1 left-1 border-b-[3px] border-l-[3px]', m === 'se' && 'bottom-1 right-1 border-b-[3px] border-r-[3px]')} />
    </span>
  )
  return (
    <div className="absolute inset-0 touch-none" onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" style={{ left: rect.x * boxW, top: rect.y * boxH, width: rect.w * boxW, height: rect.h * boxH }} />
      </div>
      <div onPointerDown={down('move')} className="absolute cursor-move border border-white/90"
        style={{ left: rect.x * boxW, top: rect.y * boxH, width: rect.w * boxW, height: rect.h * boxH }}>
        <span className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,transparent_33.2%,rgba(255,255,255,.35)_33.3%,transparent_33.4%,transparent_66.6%,rgba(255,255,255,.35)_66.7%,transparent_66.8%),linear-gradient(to_bottom,transparent_33.2%,rgba(255,255,255,.35)_33.3%,transparent_33.4%,transparent_66.6%,rgba(255,255,255,.35)_66.7%,transparent_66.8%)]" />
        <H m="nw" cls="-left-2 -top-2 cursor-nwse-resize" />
        <H m="ne" cls="-right-2 -top-2 cursor-nesw-resize" />
        <H m="sw" cls="-bottom-2 -left-2 cursor-nesw-resize" />
        <H m="se" cls="-bottom-2 -right-2 cursor-nwse-resize" />
      </div>
    </div>
  )
}

function Slider({ label, value, onChange, onReset, min = -100, max = 100, step = 1, suffix = '', disabled }: {
  label: string; value: number; onChange: (v: number) => void; onReset?: () => void
  min?: number; max?: number; step?: number; suffix?: string; disabled?: boolean
}) {
  const shown = step < 1 ? value.toFixed(1) : String(Math.round(value))
  // Fill from the neutral value to the thumb: the two-sided sliders grow out of the centre,
  // so 0 reads as untouched; a 0..100 slider still fills from the left.
  const span = max - min
  const neutral = (clamp(0, min, max) - min) / span
  const at = (value - min) / span
  const fill = { '--a': `${Math.min(neutral, at) * 100}%`, '--b': `${Math.max(neutral, at) * 100}%` } as React.CSSProperties
  return (
    <label className={cx('flex items-center gap-3 text-sm', disabled && 'opacity-40')}>
      <span className="w-24 shrink-0 cursor-pointer text-white/80" onDoubleClick={onReset} title="Double-click to reset">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} style={fill}
        onChange={(ev) => onChange(Number(ev.target.value))} onDoubleClick={onReset}
        className="px-range flex-1" aria-label={label} />
      <span className="w-12 shrink-0 text-right tabular-nums text-white/70">{value > 0 ? `+${shown}` : shown}{suffix}</span>
    </label>
  )
}

function Tool({ label, icon: I, onClick, active, disabled }: { label: string; icon: typeof X; onClick: () => void; active?: boolean; disabled?: boolean }) {
  return <button title={label} aria-label={label} onClick={onClick} disabled={disabled} className={cx('flex size-11 items-center justify-center rounded-full transition hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent', active && 'bg-white/15 text-brand-300')}><I className="size-5" /></button>
}

function TabBtn({ label, icon: I, active, onClick }: { label: string; icon: typeof X; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={cx('flex flex-col items-center gap-1 rounded-xl px-4 py-1.5 text-xs transition', active ? 'text-brand-300' : 'text-white/70 hover:bg-white/10')}>
      <I className="size-5" />{label}
    </button>
  )
}
