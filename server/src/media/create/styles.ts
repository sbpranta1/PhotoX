/**
 * Photo remix styles. Pencil and Watercolor are plain image maths (no model, a tenth of a second);
 * Ink, Anime and Dreamy run one of the small AnimeGAN models (engine.ts), a few seconds on the CPU.
 */
import { stylise } from './engine'
import type { CreateModelKey } from './models'
import { clamp255, grey, luminance, noise, type Rgb } from './raster'
import sharp from 'sharp'

export type StyleKey = 'pencil' | 'watercolor' | 'ink' | 'anime' | 'dreamy'
export type StyleSpec = { key: StyleKey; label: string; description: string; model: Exclude<CreateModelKey, 'depth'> | null; maxSide: number }

export const STYLES: readonly StyleSpec[] = [
  { key: 'pencil', label: 'Pencil sketch', description: 'Graphite lines on paper', model: null, maxSide: 2048 },
  { key: 'watercolor', label: 'Watercolor', description: 'Soft washes with darker rims', model: null, maxSide: 2048 },
  { key: 'ink', label: 'Ink', description: 'Bold ink lines, best on portraits', model: 'sketch', maxSide: 1536 },
  { key: 'anime', label: 'Anime', description: 'Hand-painted film look', model: 'hayao', maxSide: 1536 },
  { key: 'dreamy', label: 'Dreamy', description: 'Bright skies and vivid colour', model: 'shinkai', maxSide: 1536 },
]
export const styleSpec = (key: string) => STYLES.find((s) => s.key === key) ?? null

/** Colour-dodge pencil sketch with a light graphite wash and paper grain. */
export async function pencil(img: Rgb): Promise<Rgb> {
  const { width: w, height: h } = img
  const s = Math.max(w, h) / 1024
  const g = await grey(luminance(img), w, h, (p) => p.normalise())
  const bl = await grey(g, w, h, (p) => p.blur(Math.max(0.3, 8 * s)))
  const n = await grey(noise(w * h), w, h, (p) => p.blur(0.7))
  const out = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) {
    const dodge = Math.min(255, (g[i]! * 255) / Math.max(1, bl[i]!))
    const shade = 255 - (255 - g[i]!) * 0.3
    let v = 255 * Math.pow(dodge / 255, 2) * (shade / 255)
    v = clamp255(255 - (255 - v) * (1 + ((n[i]! - 128) / 128) * 0.25))
    out[i * 3] = v; out[i * 3 + 1] = v; out[i * 3 + 2] = v
  }
  return { data: out, width: w, height: h }
}

/** Flattened colour washes, lighter like pigment on paper, with darker rims and paper texture. */
export async function watercolor(img: Rgb): Promise<Rgb> {
  const { width: w, height: h } = img
  const s = Math.max(w, h) / 1024
  const b = await sharp(Buffer.from(img.data), { raw: { width: w, height: h, channels: 3 } })
    .median(Math.max(3, Math.round(9 * s) | 1)).modulate({ saturation: 1.15 }).raw().toBuffer()
  const base = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
  const g = luminance({ data: base, width: w, height: h })
  const b1 = await grey(g, w, h, (p) => p.blur(Math.max(0.3, 1.2 * s)))
  const b2 = await grey(g, w, h, (p) => p.blur(Math.max(0.3, 4 * s)))
  const lo = await grey(noise(w * h, 3), w, h, (p) => p.blur(Math.max(0.3, 18 * s)).normalise())
  const hi = await grey(noise(w * h, 9), w, h, (p) => p.blur(Math.max(0.3, 1.1 * s)))
  const out = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) {
    const edge = Math.min(0.3, Math.max(0, b2[i]! - b1[i]! - 2) / 45)
    const k = 1 - edge - ((lo[i]! - 128) / 128) * 0.07 - ((hi[i]! - 128) / 128) * 0.045
    for (let c = 0; c < 3; c++) out[i * 3 + c] = clamp255((255 - (255 - base[i * 3 + c]!) * 0.8) * k + 6)
  }
  return { data: out, width: w, height: h }
}

/** Size the image is worked at for a style: inside maxSide, and multiples of 32 for the models. */
export function styleSize(width: number, height: number, style: StyleSpec, maxSide = style.maxSide) {
  const k = Math.min(1, maxSide / Math.max(width, height))
  const step = style.model ? 32 : 2
  const r = (n: number) => Math.max(step, Math.round((n * k) / step) * step)
  return { width: r(width), height: r(height) }
}

export async function applyStyle(style: StyleSpec, img: Rgb): Promise<Rgb> {
  if (style.key === 'pencil') return pencil(img)
  if (style.key === 'watercolor') return watercolor(img)
  return stylise(style.model!, img)
}
