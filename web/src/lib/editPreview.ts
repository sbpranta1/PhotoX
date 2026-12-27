import { useEffect, useRef, useState } from 'react'
import type { EditWorkerOut } from './editWorker'
import { processPixels, sourceFrame, type EditValues } from './editmath'

/** Longest side of the working copy the preview is rendered from. */
const PREVIEW_SIDE = 1600
/** Longest side of the copy the filter strip thumbnails are made from. */
const THUMB_SIDE = 96

type Loaded = { width: number; height: number; natural: { w: number; h: number }; data: Uint8ClampedArray }

async function loadSource(src: string, signal: AbortSignal): Promise<Loaded> {
  const img = new Image()
  img.decoding = 'async'
  img.src = src
  await img.decode()
  if (signal.aborted) throw new Error('aborted')
  const nw = img.naturalWidth, nh = img.naturalHeight
  const scale = Math.min(1, PREVIEW_SIDE / Math.max(nw, nh))
  const width = Math.max(1, Math.round(nw * scale)), height = Math.max(1, Math.round(nh * scale))
  const c = document.createElement('canvas')
  c.width = width; c.height = height
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(img, 0, 0, width, height)
  const full = ctx.getImageData(0, 0, width, height)
  return { width, height, natural: { w: nw, h: nh }, data: full.data }
}

/**
 * The small bitmap every look thumbnail is painted from. Decoded once per photo and
 * shared, so the Suggestions and Filters strips cost one decode between them.
 */
const thumbCache = new Map<string, ImageData>()
const thumbPending = new Map<string, Promise<ImageData>>()

async function loadThumb(src: string): Promise<ImageData> {
  const hit = thumbCache.get(src)
  if (hit) return hit
  const pending = thumbPending.get(src)
  if (pending) return pending
  const job = (async () => {
    const img = new Image()
    img.decoding = 'async'
    img.src = src
    await img.decode()
    const s = Math.min(1, THUMB_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * s)), h = Math.max(1, Math.round(img.naturalHeight * s))
    const c = document.createElement('canvas')
    c.width = w; c.height = h
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(img, 0, 0, w, h)
    const data = ctx.getImageData(0, 0, w, h)
    thumbCache.set(src, data)
    thumbPending.delete(src)
    return data
  })()
  thumbPending.set(src, job)
  return job
}

/** The shared look-thumbnail source, or null until it has decoded. */
export function useThumbSource(src: string): ImageData | null {
  const [thumb, setThumb] = useState<ImageData | null>(() => thumbCache.get(src) ?? null)
  useEffect(() => {
    let live = true
    setThumb(thumbCache.get(src) ?? null)
    loadThumb(src).then((t) => { if (live) setThumb(t) }).catch(() => {})
    return () => { live = false }
  }, [src])
  return thumb
}

/**
 * Keeps a <canvas> showing `edits` applied to `src`. Renders in a worker, one frame at a
 * time, always catching up to the latest value, and paints on an animation frame so a
 * slider drag stays smooth.
 */
export function useEditPreview(src: string, edits: Partial<EditValues>) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const worker = useRef<Worker | null>(null)
  const busy = useRef(false)
  const want = useRef<Partial<EditValues> | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    const ac = new AbortController()
    setLoaded(null)
    loadSource(src, ac.signal).then((l) => { if (!ac.signal.aborted) setLoaded(l) }).catch(() => {})
    return () => ac.abort()
  }, [src])

  useEffect(() => {
    if (!loaded) return
    const w = new Worker(new URL('./editWorker.ts', import.meta.url), { type: 'module' })
    worker.current = w
    busy.current = false
    const copy = new Uint8ClampedArray(loaded.data)
    w.postMessage({ type: 'source', width: loaded.width, height: loaded.height, buffer: copy.buffer }, [copy.buffer])
    let frame = 0
    w.onmessage = (ev: MessageEvent<EditWorkerOut>) => {
      const { width, height, buffer } = ev.data
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const el = canvas.current
        if (el) {
          if (el.width !== width || el.height !== height) { el.width = width; el.height = height }
          el.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(buffer), width, height), 0, 0)
        }
        busy.current = false
        const next = want.current
        if (next) {
          want.current = null
          w.postMessage({ type: 'render', id: ++seq.current, edits: next, frame: sourceFrame(next, loaded.width, loaded.height) })
          busy.current = true
        }
      })
    }
    return () => { cancelAnimationFrame(frame); w.terminate(); worker.current = null }
  }, [loaded])

  useEffect(() => {
    const w = worker.current
    if (!w || !loaded) return
    if (busy.current) { want.current = edits; return }
    busy.current = true
    // The crop is a CSS transform here but a real crop on the server, so the worker is told
    // where the finished picture sits: that is what keeps the vignette and the definition
    // radius in the same place in the preview as in the saved render.
    w.postMessage({ type: 'render', id: ++seq.current, edits, frame: sourceFrame(edits, loaded.width, loaded.height) })
  })

  return { canvasRef: canvas, natural: loaded?.natural ?? null, size: loaded ? { w: loaded.width, h: loaded.height } : null }
}

/** One filter strip thumbnail, rendered with the same maths as the big preview. */
export function paintThumb(el: HTMLCanvasElement, source: ImageData, edits: Partial<EditValues>) {
  const data = new Uint8ClampedArray(source.data)
  processPixels(data, source.width, source.height, 4, edits)
  el.width = source.width; el.height = source.height
  el.getContext('2d')!.putImageData(new ImageData(data, source.width, source.height), 0, 0)
}
