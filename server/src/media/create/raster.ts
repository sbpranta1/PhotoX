/** Plain RGB pixel buffers shared by the Create renderers (collage, movie, animation, cinematic, remix). */
import sharp, { type Sharp } from 'sharp'

export type Rgb = { data: Uint8Array; width: number; height: number }

export const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)
export const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

/** Decode to 8-bit sRGB RGB, optionally fitted inside a box (never enlarged unless `enlarge`). */
export async function toRgb(img: Sharp, box?: { width: number; height: number; fit?: 'inside' | 'cover' | 'fill'; enlarge?: boolean; position?: string }): Promise<Rgb> {
  let p = img.clone()
  if (box) p = p.resize(box.width, box.height, { fit: box.fit ?? 'inside', withoutEnlargement: box.fit === 'inside' && !box.enlarge, position: (box.position as any) ?? 'centre', kernel: 'lanczos3' })
  const { data, info } = await p.toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height }
}

export const fromRgb = (img: Rgb) => sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 3 } })

/** One grey channel (Rec. 601 weights). */
export function luminance(img: Rgb): Uint8Array {
  const n = img.width * img.height, g = new Uint8Array(n), d = img.data
  for (let i = 0; i < n; i++) g[i] = 0.299 * d[i * 3]! + 0.587 * d[i * 3 + 1]! + 0.114 * d[i * 3 + 2]!
  return g
}

/** Deterministic white noise (mulberry32), so the same photo always gives the same picture. */
export function noise(n: number, seed = 7): Uint8Array {
  let a = seed >>> 0
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    out[i] = (t ^ (t >>> 14)) >>> 24
  }
  return out
}

/** A seeded random number generator in [0, 1). */
export function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Run a sharp operation on one grey channel and get one channel back (sharp returns 3 unless told). */
export async function grey(data: Uint8Array, width: number, height: number, op: (s: Sharp) => Sharp): Promise<Uint8Array> {
  const buf = await op(sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 1 } })).extractChannel(0).raw().toBuffer()
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

/**
 * Draw `src` scaled by `scale` and shifted so that source point (sx, sy) lands on output (0, 0): the
 * Ken Burns move. Bilinear, sub-pixel exact (no jitter in slow zooms), edges clamped.
 */
export function sampleAffine(src: Rgb, out: Uint8Array, outW: number, outH: number, sx: number, sy: number, scale: number) {
  const W = src.width, H = src.height, s = src.data
  const inv = 1 / scale
  const x0 = new Int32Array(outW), fx = new Float32Array(outW)
  for (let x = 0; x < outW; x++) {
    let q = sx + (x + 0.5) * inv - 0.5
    if (q < 0) q = 0; else if (q > W - 1.001) q = W - 1.001
    x0[x] = q | 0; fx[x] = q - (q | 0)
  }
  let o = 0
  for (let y = 0; y < outH; y++) {
    let q = sy + (y + 0.5) * inv - 0.5
    if (q < 0) q = 0; else if (q > H - 1.001) q = H - 1.001
    const y0 = q | 0, fy = q - y0
    const r0 = y0 * W * 3, r1 = r0 + W * 3
    for (let x = 0; x < outW; x++) {
      const a = r0 + x0[x]! * 3, c = r1 + x0[x]! * 3, f = fx[x]!
      for (let ch = 0; ch < 3; ch++) {
        const top = s[a + ch]! + (s[a + 3 + ch]! - s[a + ch]!) * f
        const bot = s[c + ch]! + (s[c + 3 + ch]! - s[c + ch]!) * f
        out[o++] = top + (bot - top) * fy + 0.5
      }
    }
  }
}

/** out = a*(1-t) + b*t, in place into `out` (may be a or b). */
export function blend(a: Uint8Array, b: Uint8Array, t: number, out: Uint8Array) {
  const k = Math.round(t * 256)
  for (let i = 0; i < out.length; i++) out[i] = (a[i]! * (256 - k) + b[i]! * k) >> 8
}

/** Alpha-composite a premultiplied-free RGBA overlay on top of an RGB frame, faded by `opacity`. */
export function overlay(frame: Uint8Array, rgba: Uint8Array, opacity: number) {
  if (opacity <= 0) return
  const n = frame.length / 3
  for (let i = 0; i < n; i++) {
    const al = (rgba[i * 4 + 3]! / 255) * opacity
    if (al <= 0) continue
    for (let c = 0; c < 3; c++) frame[i * 3 + c] = frame[i * 3 + c]! + (rgba[i * 4 + c]! - frame[i * 3 + c]!) * al
  }
}
