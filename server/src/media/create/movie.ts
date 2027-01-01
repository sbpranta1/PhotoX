/**
 * Movies ("highlight videos"): photos one after another with a slow Ken Burns zoom and pan, crossfades
 * between them, a title over the first one, music (music.ts) and a fade to black at the end.
 *
 * Every frame is drawn here (raster.ts, sub-pixel exact) and piped to ffmpeg (encode.ts). Only the
 * photos on screen are held in memory, so a 50-photo movie needs no more than a 5-photo one.
 */
import { rm } from 'node:fs/promises'
import sharp, { type Sharp } from 'sharp'
import { encodeFrames, type Encoder } from './encode'
import { synthMusic, wavBytes, type Mood } from './music'
import { blend, even, overlay, rng, sampleAffine, toRgb, type Rgb } from './raster'

export const MOVIE = { long: 1920, short: 1080, fps: 30, slide: 3.4, fade: 0.8, tail: 1.2, zoom: 1.14 }

export type Slide = { start: number; end: number; zoomFrom: number; zoomTo: number; panFrom: [number, number]; panTo: [number, number] }

/**
 * Timing and motion of every slide. Pure and seeded, so a movie can be made again identically.
 * Slides alternate between zooming in and out, each drifting a little in its own direction.
 */
export function planMovie(count: number, seed = 1): { slides: Slide[]; duration: number } {
  const r = rng(seed)
  const slides: Slide[] = []
  for (let i = 0; i < count; i++) {
    const start = i * (MOVIE.slide - MOVIE.fade)
    const last = i === count - 1
    const end = start + MOVIE.slide + (last ? MOVIE.tail : 0)
    const zoomIn = i % 2 === 0
    const a = r() * Math.PI * 2, d = 0.5 + r() * 0.5
    const pan: [number, number] = [Math.cos(a) * d, Math.sin(a) * d]
    slides.push({
      start, end,
      zoomFrom: zoomIn ? 1 : MOVIE.zoom, zoomTo: zoomIn ? MOVIE.zoom : 1,
      panFrom: [-pan[0] * 0.6, -pan[1] * 0.6], panTo: [pan[0] * 0.6, pan[1] * 0.6],
    })
  }
  return { slides, duration: slides.length ? slides[slides.length - 1]!.end : 0 }
}

/** Landscape unless most photos are portrait. */
export function movieSize(aspects: number[]) {
  const portrait = aspects.filter((a) => a < 0.95).length > aspects.length / 2
  return portrait ? { width: MOVIE.short, height: MOVIE.long } : { width: MOVIE.long, height: MOVIE.short }
}

const ease = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u))

/**
 * A photo prepared for its slide: the output's shape, MOVIE.zoom times its size. Photos of about the
 * right shape fill it (cropped around what matters most); others sit whole on a blurred copy of themselves.
 */
export async function slideCanvas(photo: Sharp, width: number, height: number): Promise<Rgb> {
  const cw = even(width * MOVIE.zoom), ch = even(height * MOVIE.zoom)
  const meta = await photo.clone().metadata()
  const pw = meta.autoOrient?.width ?? meta.width ?? cw, ph = meta.autoOrient?.height ?? meta.height ?? ch
  const off = Math.abs(Math.log((pw / ph) / (width / height)))
  if (off < Math.log(1.35)) return toRgb(photo, { width: cw, height: ch, fit: 'cover', position: 'attention' })
  const bg = await photo.clone().resize(Math.round(cw / 8), Math.round(ch / 8), { fit: 'cover' }).blur(6).modulate({ brightness: 0.55 })
    .resize(cw, ch, { fit: 'fill', kernel: 'cubic' }).removeAlpha().png({ compressionLevel: 0 }).toBuffer()
  const fg = await photo.clone().resize(Math.round(cw * 0.98), Math.round(ch * 0.98), { fit: 'inside' }).removeAlpha().png({ compressionLevel: 0 }).toBuffer({ resolveWithObject: true })
  return toRgb(sharp(bg).composite([{ input: fg.data, left: Math.round((cw - fg.info.width) / 2), top: Math.round((ch - fg.info.height) / 2) }]))
}

/** Where the camera is on one slide at time `t` (seconds into the movie). */
export function slideView(s: Slide, t: number, canvasW: number, canvasH: number, outW: number) {
  const u = ease((t - s.start) / (s.end - s.start))
  const z = s.zoomFrom + (s.zoomTo - s.zoomFrom) * u
  const winW = canvasW / z, winH = canvasH / z
  const px = s.panFrom[0] + (s.panTo[0] - s.panFrom[0]) * u, py = s.panFrom[1] + (s.panTo[1] - s.panFrom[1]) * u
  const cx = canvasW / 2 + px * (canvasW - winW) / 2, cy = canvasH / 2 + py * (canvasH - winH) / 2
  return { sx: cx - winW / 2, sy: cy - winH / 2, scale: outW / winW }
}

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)

/** The title card overlay (RGBA, output size): big title, smaller subtitle, on a soft dark gradient. */
export async function titleOverlay(width: number, height: number, title: string, subtitle: string | null): Promise<Uint8Array | null> {
  const u = Math.min(width, height)
  const t = title.trim().slice(0, 48)
  if (!t) return null
  const fam = "'Google Sans', 'Product Sans', Roboto, 'DejaVu Sans', 'Segoe UI', Arial, sans-serif"
  const size = Math.round(u * (t.length > 24 ? 0.08 : 0.11))
  const sub = subtitle ? Math.round(u * 0.046) : 0
  const cy = height * 0.5
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs><radialGradient id="g" cx="50%" cy="50%" r="60%"><stop offset="0" stop-color="#000" stop-opacity="0.45"/><stop offset="1" stop-color="#000" stop-opacity="0.15"/></radialGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <text x="50%" y="${cy + size * 0.32}" text-anchor="middle" font-family="${fam}" font-size="${size}" font-weight="500" fill="#fff">${xml(t)}</text>
  ${subtitle ? `<text x="50%" y="${cy + size * 0.32 + sub * 1.9}" text-anchor="middle" font-family="${fam}" font-size="${sub}" fill="#fff" fill-opacity="0.9">${xml(subtitle.slice(0, 60))}</text>` : ''}
</svg>`
  try {
    const { data } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  } catch (e) {
    console.warn('[create] title could not be drawn:', (e as Error)?.message ?? e)
    return null
  }
}

export type MovieInput = {
  photos: (() => Promise<Sharp>)[]
  aspects: number[]
  title: string
  subtitle: string | null
  mood: Mood
  output: string
  audioTmp: string
  seed?: number
  onProgress?: (fraction: number) => Promise<void> | void
}

export async function renderMovie(m: MovieInput): Promise<{ duration: number; encoder: Encoder; width: number; height: number }> {
  const { width, height } = movieSize(m.aspects)
  const { slides, duration } = planMovie(m.photos.length, m.seed)
  const fps = MOVIE.fps
  const frames = Math.round(duration * fps)
  if (m.mood !== 'none') {
    const { left, right } = synthMusic(m.mood, frames / fps)
    await Bun.write(m.audioTmp, wavBytes(left, right))
  }
  const title = await titleOverlay(width, height, m.title, m.subtitle)
  try {
    const encoder = await encodeFrames({ width, height, fps, output: m.output, audio: m.mood !== 'none' ? m.audioTmp : null }, async (sink) => {
      const canvases = new Map<number, Promise<Rgb>>()
      const canvas = (i: number) => {
        let c = canvases.get(i)
        if (!c) { c = m.photos[i]!().then((p) => slideCanvas(p, width, height)); canvases.set(i, c) }
        return c
      }
      const a = new Uint8Array(width * height * 3), b = new Uint8Array(width * height * 3)
      let lastReport = 0
      for (let f = 0; f < frames; f++) {
        const t = f / fps
        const on = slides.map((s, i) => [s, i] as const).filter(([s]) => t >= s.start && t < s.end)
        if (!on.length) on.push([slides[slides.length - 1]!, slides.length - 1])
        // Drop photos that are done and start decoding the next one early.
        for (const k of [...canvases.keys()]) if (k < on[0]![1]) canvases.delete(k)
        const next = on[on.length - 1]![1] + 1
        if (next < slides.length) canvas(next)
        const draw = async ([s, i]: readonly [Slide, number], out: Uint8Array) => {
          const c = await canvas(i)
          const v = slideView(s, t, c.width, c.height, width)
          sampleAffine(c, out, width, height, v.sx, v.sy, v.scale)
        }
        await draw(on[0]!, a)
        if (on.length > 1) {
          await draw(on[1]!, b)
          blend(a, b, ease((t - on[1]![0].start) / MOVIE.fade), a)
        }
        if (title && t < MOVIE.slide) overlay(a, title, Math.min(1, Math.max(0, (t - 0.25) / 0.5), Math.max(0, (MOVIE.slide - MOVIE.fade - t) / 0.5)))
        const toEnd = duration - t
        if (toEnd < 1) blend(a, b.fill(0), 1 - toEnd, a)
        await sink.write(a)
        if (m.onProgress && f - lastReport >= fps * 2) { lastReport = f; await m.onProgress(f / frames) }
      }
    })
    return { duration: frames / fps, encoder, width, height }
  } finally {
    await rm(m.audioTmp, { force: true })
  }
}
