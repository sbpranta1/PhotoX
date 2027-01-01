/**
 * Runs the Create models (models.ts) on onnxruntime-node, CPU only: each is small, used a few times a day,
 * and the CPU keeps the GPU free for video. Sessions are loaded on first use and let go after a few
 * idle minutes, so a server that never makes a cinematic photo never holds the memory.
 *
 * PHOTOX_CREATE_ENGINE=fake (never in production) swaps in stand-ins with the same shapes, so the
 * test suite and the smoke run exercise every code path without downloading anything.
 */
import { cpus } from 'node:os'
import { config } from '../../config'
import { createModelPath, type CreateModelKey } from './models'
import type { Rgb } from './raster'

export const usingTestCreateEngine = () => process.env.PHOTOX_CREATE_ENGINE === 'fake' && !config.isProd

const sessions = new Map<CreateModelKey, Promise<any>>()
let idle: ReturnType<typeof setTimeout> | null = null

async function session(key: CreateModelKey) {
  let s = sessions.get(key)
  if (!s) {
    s = (async () => {
      const ort = (await import('onnxruntime-node')).default
      ort.env.logLevel = 'error'
      const threads = Math.max(1, Math.min(6, Math.floor(cpus().length / 2)))
      return ort.InferenceSession.create(createModelPath(key), { executionProviders: ['cpu'], logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1 })
    })()
    sessions.set(key, s)
    s.catch(() => sessions.delete(key))
  }
  if (idle) clearTimeout(idle)
  idle = setTimeout(() => { void releaseCreateEngine() }, 5 * 60_000)
  idle.unref?.()
  return s
}

export async function releaseCreateEngine() {
  const list = [...sessions.values()]
  sessions.clear()
  for (const s of list) await s.then((x: any) => x.release?.()).catch(() => {})
}

/** Depth Anything wants sides that are multiples of 14, about 518 on the short side. */
export function depthInputSize(width: number, height: number, short = 518) {
  const k = short / Math.min(width, height)
  return { width: Math.max(14, Math.round((width * k) / 14) * 14), height: Math.max(14, Math.round((height * k) / 14) * 14) }
}

/**
 * Relative depth of `img` (already resized to depthInputSize), 0 = farthest, 1 = nearest, one value
 * per pixel of the input.
 */
export async function estimateDepth(img: Rgb): Promise<Float32Array> {
  const n = img.width * img.height
  let raw: Float32Array
  if (usingTestCreateEngine()) {
    // Stand-in: the bottom of a picture is usually nearer than the top.
    raw = new Float32Array(n)
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) raw[y * img.width + x] = y / img.height + img.data[(y * img.width + x) * 3]! / 2550
  } else {
    const ort = (await import('onnxruntime-node')).default
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225]
    const x = new Float32Array(3 * n)
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = (img.data[i * 3 + c]! / 255 - mean[c]!) / std[c]!
    const s = await session('depth')
    const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, img.height, img.width]) })
    raw = r[s.outputNames[0]].data as Float32Array
  }
  let mn = Infinity, mx = -Infinity
  for (let i = 0; i < n; i++) { const v = raw[i]!; if (v < mn) mn = v; if (v > mx) mx = v }
  const out = new Float32Array(n), span = mx - mn || 1
  for (let i = 0; i < n; i++) out[i] = (raw[i]! - mn) / span
  return out
}

/** AnimeGAN models: NHWC, -1..1 in and out, sides multiples of 32. */
export async function stylise(key: Exclude<CreateModelKey, 'depth'>, img: Rgb): Promise<Rgb> {
  const n = img.width * img.height
  const out = new Uint8Array(n * 3)
  if (usingTestCreateEngine()) {
    // Stand-in: a warm, flattened copy, enough to tell it changed.
    for (let i = 0; i < n * 3; i++) out[i] = (img.data[i]! >> 5 << 5) | (i % 3 === 0 ? 24 : 8)
    return { data: out, width: img.width, height: img.height }
  }
  const ort = (await import('onnxruntime-node')).default
  const x = new Float32Array(n * 3)
  for (let i = 0; i < n * 3; i++) x[i] = img.data[i]! / 127.5 - 1
  const s = await session(key)
  const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, img.height, img.width, 3]) })
  const y = r[s.outputNames[0]].data as Float32Array
  for (let i = 0; i < n * 3; i++) { const v = (y[i]! + 1) * 127.5; out[i] = v < 0 ? 0 : v > 255 ? 255 : v }
  return { data: out, width: img.width, height: img.height }
}
