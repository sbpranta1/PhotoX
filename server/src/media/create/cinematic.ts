/**
 * Cinematic photos: the camera glides into a still photo and near things move more than far ones, so it
 * looks filmed in 3D. Depth comes from Depth Anything V2 (engine.ts); each frame is drawn by pushing
 * every pixel by its depth, then piped to ffmpeg.
 */
import type { Sharp } from 'sharp'
import { depthInputSize, estimateDepth } from './engine'
import { encodeFrames } from './encode'
import { even, grey, toRgb, type Rgb } from './raster'

export const CINEMATIC = { long: 1920, short: 1080, fps: 30, seconds: 6, sourceScale: 1.25 }

/** Output size: the photo's shape, inside 1920 x 1080 (either way round), even sides. */
export function cinematicSize(width: number, height: number) {
  const k = Math.min(1, CINEMATIC.long / Math.max(width, height), CINEMATIC.short / Math.min(width, height))
  return { width: even(width * k), height: even(height * k) }
}

/** Camera at progress `e` (0..1, eased): far things zoom 4 %, near ones up to 20 %, with a small sideways drift. */
export const cameraAt = (e: number, sourceWidth: number) => ({ zFar: 1 + 0.04 * e, zNear: 0.16 * e, pan: 0.02 * sourceWidth * (e - 0.5) })

/**
 * One frame. For each output pixel, find the source pixel that lands there (inverse warp, solved by a
 * few fixed-point steps because the shift depends on the depth where it comes from), sampled bilinearly.
 */
export function cinematicFrame(src: Rgb, depth: Float32Array, out: Uint8Array, W: number, H: number, e: number) {
  const SW = src.width, SH = src.height, s = src.data
  const { zFar, zNear, pan } = cameraAt(e, SW)
  const cx = SW / 2, cy = SH / 2, kx = SW / W, ky = SH / H
  let o = 0
  for (let y = 0; y < H; y++) {
    const py = (y + 0.5) * ky
    for (let x = 0; x < W; x++) {
      const px = (x + 0.5) * kx
      let qx = px, qy = py
      for (let it = 0; it < 3; it++) {
        const ix = qx < 0 ? 0 : qx > SW - 1 ? SW - 1 : qx | 0, iy = qy < 0 ? 0 : qy > SH - 1 ? SH - 1 : qy | 0
        const d = depth[iy * SW + ix]!
        const z = zFar + zNear * d
        qx = cx + (px - cx) / z - pan * d; qy = cy + (py - cy) / z
      }
      if (qx < 0) qx = 0; else if (qx > SW - 1.001) qx = SW - 1.001
      if (qy < 0) qy = 0; else if (qy > SH - 1.001) qy = SH - 1.001
      const x0 = qx | 0, y0 = qy | 0, fx = qx - x0, fy = qy - y0
      const a = (y0 * SW + x0) * 3, c = a + SW * 3
      for (let ch = 0; ch < 3; ch++) {
        const top = s[a + ch]! + (s[a + 3 + ch]! - s[a + ch]!) * fx, bot = s[c + ch]! + (s[c + 3 + ch]! - s[c + ch]!) * fx
        out[o++] = top + (bot - top) * fy + 0.5
      }
    }
  }
}

export async function renderCinematic(photo: Sharp, output: string, onProgress?: (f: number) => Promise<void> | void) {
  const meta = await photo.clone().metadata()
  const pw = meta.width ?? 1, ph = meta.height ?? 1
  const { width: W, height: H } = cinematicSize(pw, ph)
  // Source a little larger than the output (as big as the photo allows), so the zoom stays sharp.
  const k = Math.min(CINEMATIC.sourceScale, pw / W)
  const SW = Math.max(W, Math.round(W * k)), SH = Math.max(H, Math.round(H * k))
  const src = await toRgb(photo, { width: SW, height: SH, fit: 'fill' })
  const dsz = depthInputSize(pw, ph)
  const d = await estimateDepth(await toRgb(photo, { width: dsz.width, height: dsz.height, fit: 'fill' }))
  const d8 = new Uint8Array(d.length)
  for (let i = 0; i < d.length; i++) d8[i] = d[i]! * 255
  // Near areas spread out a little and edges soften, so objects do not tear at their outlines.
  const s = SW / 1280
  const up = await grey(d8, dsz.width, dsz.height, (p) => p.resize(SW, SH, { fit: 'fill' }))
  const soft = await grey(up, SW, SH, (p) => p.dilate(Math.max(1, Math.round(3 * s))).blur(Math.max(0.5, 2 * s)))
  const depth = new Float32Array(SW * SH)
  for (let i = 0; i < depth.length; i++) depth[i] = soft[i]! / 255
  const frames = CINEMATIC.seconds * CINEMATIC.fps
  const out = new Uint8Array(W * H * 3)
  await encodeFrames({ width: W, height: H, fps: CINEMATIC.fps, output }, async (sink) => {
    for (let f = 0; f < frames; f++) {
      const u = f / (frames - 1)
      cinematicFrame(src, depth, out, W, H, u * u * (3 - 2 * u))
      await sink.write(out)
      if (onProgress && f % 30 === 0) await onProgress(f / frames)
    }
  })
  return { width: W, height: H, frames }
}
