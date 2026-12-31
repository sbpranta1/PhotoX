/**
 * CLIP behind one small interface: a photo -> vector, a search -> vector, both in the same 512-number
 * space, so "beach" and a photo of a beach end up close together.
 *
 * Runs on onnxruntime-node. The CPU is the default and is plenty for a family library (roughly a tenth
 * of a second per photo on a Ryzen 5). With "Use the NVIDIA GPU" on, the CUDA provider is tried first;
 * if this build has no CUDA libraries the session quietly falls back to the CPU and the admin page says
 * so (status.provider / status.gpuError).
 */
import { cpus } from 'node:os'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { config } from '../../config'
import { smartModelPath } from './models'
import { ClipTokenizer, CONTEXT } from './tokenizer'
import { DIM, l2normalise } from './vectors'

export const IMAGE_SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

export type SmartEngine = {
  /** Vector of one picture (any format sharp reads). */
  embedImage(bytes: Buffer): Promise<Float32Array>
  /** Vector of a search phrase. */
  embedText(text: string): Promise<Float32Array>
  close(): Promise<void>
  provider: 'cpu' | 'cuda' | 'test'
}

export const engineStatus = { provider: null as null | 'cpu' | 'cuda' | 'test', gpuError: null as string | null }

/** CLIP's preprocessing: shortest side to 224 (bicubic), centre crop, scale to 0..1, normalise, CHW. */
export async function pixelValues(bytes: Buffer): Promise<Float32Array> {
  const { data } = await sharp(bytes, { failOn: 'none' })
    .removeAlpha()
    .resize(IMAGE_SIZE, IMAGE_SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  const plane = IMAGE_SIZE * IMAGE_SIZE
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (data[i * 3 + c]! / 255 - MEAN[c]!) / STD[c]!
  }
  return out
}

/**
 * Searches are short and CLIP was trained on captions, so a bare word is also asked as "a photo of ...";
 * the two vectors are averaged (the usual prompt-ensembling trick, a few points better on single words).
 */
export function prompts(text: string): string[] {
  const t = text.trim()
  if (!t) return []
  const words = t.split(/\s+/).length
  return words <= 3 && !/^(a|an|the|photo|picture|image)\b/i.test(t) ? [t, `a photo of ${t}`] : [t]
}

async function onnxEngine(gpu: boolean): Promise<SmartEngine> {
  const ort = (await import('onnxruntime-node')).default
  ort.env.logLevel = 'error'
  // Two threads for pictures: fast enough to get through a big import overnight, while thumbnails and
  // video keep the other cores. Searches get one thread and are still well under 100 ms.
  const threads = Math.max(1, Math.min(4, Math.floor(cpus().length / 4)))
  const cpuOpts = { executionProviders: ['cpu'], logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1 } as const
  let vision: any, provider: 'cpu' | 'cuda' = 'cpu'
  engineStatus.gpuError = null
  if (gpu) {
    try {
      vision = await ort.InferenceSession.create(smartModelPath('vision'), { executionProviders: [{ name: 'cuda', deviceId: 0 } as any], logSeverityLevel: 3 })
      provider = 'cuda'
    } catch (e: any) {
      engineStatus.gpuError = String(e?.message ?? e).split('\n')[0]!.slice(0, 300)
      console.warn('[smart] NVIDIA GPU not usable, using the CPU:', engineStatus.gpuError)
    }
  }
  vision ??= await ort.InferenceSession.create(smartModelPath('vision'), cpuOpts)
  const text = await ort.InferenceSession.create(smartModelPath('text'), { ...cpuOpts, intraOpNumThreads: 1 })
  const tokenizer = new ClipTokenizer(JSON.parse(await readFile(smartModelPath('vocab'), 'utf8')), await readFile(smartModelPath('merges'), 'utf8'))
  const vIn = vision.inputNames[0]!, vOut = vision.outputNames.includes('image_embeds') ? 'image_embeds' : vision.outputNames[0]!
  const tIn = text.inputNames[0]!, tOut = text.outputNames.includes('text_embeds') ? 'text_embeds' : text.outputNames[0]!
  engineStatus.provider = provider

  const embedOne = async (phrase: string) => {
    const { ids } = tokenizer.tokenize(phrase)
    const input = new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, CONTEXT])
    const out = await text.run({ [tIn]: input })
    return l2normalise(out[tOut]!.data as Float32Array)
  }

  return {
    provider,
    async embedImage(bytes) {
      const input = new ort.Tensor('float32', await pixelValues(bytes), [1, 3, IMAGE_SIZE, IMAGE_SIZE])
      const out = await vision.run({ [vIn]: input })
      return l2normalise(Float32Array.from(out[vOut]!.data as Float32Array))
    },
    async embedText(q) {
      const list = prompts(q)
      const sum = new Float32Array(DIM)
      for (const p of list) { const v = await embedOne(p); for (let i = 0; i < DIM; i++) sum[i]! += v[i]! }
      return l2normalise(sum)
    },
    async close() {
      await vision.release?.().catch(() => {})
      await text.release?.().catch(() => {})
    },
  }
}

/**
 * Stand-in for tests (PHOTOX_SMART_ENGINE=fake, never in production): a picture's vector is its average
 * colour's hue on a circle, and the words "red", "green" and "blue" are vectors at those hues. Enough to
 * exercise indexing, search ranking and duplicate grouping without a 400 MB download.
 */
export function testSmartEngine(): SmartEngine {
  const a = new Float32Array(DIM), b = new Float32Array(DIM), c = new Float32Array(DIM)
  for (let i = 0; i < DIM; i++) { a[i] = Math.sin(i * 1.3); b[i] = Math.cos(i * 0.7); c[i] = Math.sin(i * 0.31 + 1) }
  const na = l2normalise(a)
  const orth = (v: Float32Array, ...basis: Float32Array[]) => {
    const out = Float32Array.from(v)
    for (const e of basis) { let d = 0; for (let i = 0; i < DIM; i++) d += out[i]! * e[i]!; for (let i = 0; i < DIM; i++) out[i]! -= d * e[i]! }
    return l2normalise(out)
  }
  const nb = orth(b, na), nc = orth(c, na, nb)
  // Every real CLIP vector shares a common direction; so do these (cosine of unrelated things ~0.5).
  const at = (theta: number) => {
    const v = new Float32Array(DIM)
    for (let i = 0; i < DIM; i++) v[i] = nc[i]! * 0.7 + 0.7 * (na[i]! * Math.cos(theta) + nb[i]! * Math.sin(theta))
    return l2normalise(v)
  }
  const hue = (r: number, g: number, bl: number) => Math.atan2(Math.sqrt(3) * (g - bl), 2 * r - g - bl)
  return {
    provider: 'test',
    async embedImage(bytes) {
      const { data } = await sharp(bytes).removeAlpha().resize(16, 16, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
      let r = 0, g = 0, bl = 0
      for (let i = 0; i < data.length; i += 3) { r += data[i]!; g += data[i + 1]!; bl += data[i + 2]! }
      return at(hue(r, g, bl))
    },
    async embedText(q) {
      const t = q.toLowerCase()
      if (/\bred\b/.test(t)) return at(hue(1, 0, 0))
      if (/\bgreen\b/.test(t)) return at(hue(0, 1, 0))
      if (/\bblue\b/.test(t)) return at(hue(0, 0, 1))
      return l2normalise(Float32Array.from(nc, (x, i) => x + 0.01 * Math.sin(i)))
    },
    async close() {},
  }
}

export const usingTestSmartEngine = () => process.env.PHOTOX_SMART_ENGINE === 'fake' && !config.isProd

let engine: Promise<SmartEngine> | null = null
let engineGpu = false

export function smartEngine(gpu: boolean): Promise<SmartEngine> {
  if (engine && engineGpu !== gpu) void releaseSmartEngine()
  if (!engine) {
    engineGpu = gpu
    engine = usingTestSmartEngine()
      ? Promise.resolve(testSmartEngine()).then((e) => { engineStatus.provider = 'test'; return e })
      : onnxEngine(gpu).catch((e) => { engine = null; throw e })
  }
  return engine
}

export async function releaseSmartEngine() {
  const e = engine
  engine = null
  engineStatus.provider = null
  if (e) await e.then((x) => x.close()).catch(() => {})
}
