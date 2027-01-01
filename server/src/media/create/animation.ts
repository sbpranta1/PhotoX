/**
 * Animations: a burst of shots played as a short loop, forwards then backwards (a "boomerang"), the way
 * Google Photos turns a burst into a moving picture. The shots are lined up first, so a hand that
 * moved a little between them does not make the whole picture jump.
 */
import type { Sharp } from 'sharp'
import { encodeFrames } from './encode'
import { even, luminance, toRgb, type Rgb } from './raster'

export const ANIMATION = { long: 1440, minSeconds: 4, alignWidth: 160, maxShift: 0.06 }

/**
 * The shift (dx, dy) that best lines `b` up with `a` (both grey, same size): b(x + dx, y + dy) ≈ a(x, y).
 * Plain search over +-r pixels by mean absolute difference over the overlap.
 */
export function bestShift(a: Uint8Array, b: Uint8Array, w: number, h: number, r: number): [number, number] {
  let best = Infinity, bx = 0, by = 0
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx), y0 = Math.max(0, -dy), y1 = Math.min(h, h - dy)
    let sum = 0
    for (let y = y0; y < y1; y += 1) {
      const ra = y * w, rb = (y + dy) * w + dx
      for (let x = x0; x < x1; x++) sum += Math.abs(a[ra + x]! - b[rb + x]!)
    }
    const mean = sum / Math.max(1, (x1 - x0) * (y1 - y0))
    // A small bias towards no shift, so a still scene never drifts.
    const score = mean + 0.02 * (Math.abs(dx) + Math.abs(dy))
    if (score < best) { best = score; bx = dx; by = dy }
  }
  return [bx, by]
}

/** Frame order and speed: forwards then backwards, repeated to at least `minSeconds`. */
export function boomerang(n: number, minSeconds = ANIMATION.minSeconds): { order: number[]; fps: number } {
  const fps = n <= 4 ? 6 : n <= 10 ? 10 : 15
  const cycle = n <= 1 ? [0] : [...Array.from({ length: n }, (_, i) => i), ...Array.from({ length: Math.max(0, n - 2) }, (_, i) => n - 2 - i)]
  const order: number[] = []
  while (order.length < minSeconds * fps) order.push(...cycle)
  return { order, fps }
}

export async function renderAnimation(photos: Sharp[], output: string, onProgress?: (f: number) => Promise<void> | void) {
  if (photos.length < 2) throw new Error('An animation needs at least 2 photos')
  const first = await toRgb(photos[0]!, { width: ANIMATION.long, height: ANIMATION.long, fit: 'inside' })
  const W = even(first.width), H = even(first.height)
  const frames: Rgb[] = []
  for (const p of photos) frames.push(await toRgb(p, { width: W, height: H, fit: 'cover', position: 'centre' }))
  // Line the shots up on small grey copies, then scale the shifts up.
  const k = ANIMATION.alignWidth / W, sw = ANIMATION.alignWidth, sh = Math.max(8, Math.round(H * k))
  const small = await Promise.all(photos.map(async (p) => luminance(await toRgb(p, { width: sw, height: sh, fit: 'cover', position: 'centre' }))))
  const r = Math.max(1, Math.round(sw * ANIMATION.maxShift))
  const shifts = small.map((s, i) => (i === 0 ? [0, 0] as [number, number] : bestShift(small[0]!, s, sw, sh, r)))
  const full = shifts.map(([dx, dy]) => [Math.round(dx / k), Math.round(dy / k)] as [number, number])
  const mx = Math.max(0, ...full.map(([dx]) => Math.abs(dx))), my = Math.max(0, ...full.map(([, dy]) => Math.abs(dy)))
  const m = Math.max(mx, my)
  const ow = even(W - 2 * m - 1), oh = even(H - 2 * m - 1)
  const crop = (f: Rgb, [dx, dy]: [number, number]) => {
    const out = new Uint8Array(ow * oh * 3)
    const ox = m + dx, oy = m + dy
    for (let y = 0; y < oh; y++) out.set(f.data.subarray(((oy + y) * f.width + ox) * 3, ((oy + y) * f.width + ox + ow) * 3), y * ow * 3)
    return out
  }
  const aligned = frames.map((f, i) => crop(f, full[i]!))
  frames.length = 0
  const { order, fps } = boomerang(aligned.length)
  await encodeFrames({ width: ow, height: oh, fps, output }, async (sink) => {
    for (let i = 0; i < order.length; i++) {
      await sink.write(aligned[order[i]!]!)
      if (onProgress && i % 20 === 0) await onProgress(i / order.length)
    }
  })
  return { width: ow, height: oh, fps, frames: order.length, shifts: full }
}
