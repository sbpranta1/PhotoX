/**
 * The two models behind one small interface, so the pipeline, the unit tests and the smoke test can all
 * run the same code path with or without real model files.
 *
 * Real runs use onnxruntime-node (ONNX Runtime's prebuilt CPU library; it ships binaries for linux and
 * win32 on x64 and arm64, which covers this project's Docker image). It is loaded lazily, so an install
 * with People switched off never touches it.
 */
import { config } from '../../config'
import { ALIGNED_SIZE, toBgrPlanar, type RgbImage } from './align'
import { decodeYunet, nms, type DetectedFace } from './decode'
import { l2normalise } from './cluster'
import { MODELS, modelPath } from './models'

/** YuNet's ONNX graph fixes its input at 640x640, so images are scaled down and letterboxed into it. */
export const DETECT_SIZE = 640
/** Anything less certain than this is not reported as a face. */
export const MIN_SCORE = 0.9

export type FaceEngine = {
  /** Faces in the pixel space of `img`. */
  detect(img: RgbImage): Promise<DetectedFace[]>
  /** L2-normalised descriptor of one aligned 112x112 RGB crop. */
  embed(aligned: Uint8Array): Promise<Float32Array>
  close(): Promise<void>
}

/**
 * Scale the image to fit DETECT_SIZE and pad the rest with black (the aspect ratio has to survive, or
 * the landmarks come out skewed). Returns the padded buffer and the scale needed to map boxes back.
 */
export function letterbox(img: RgbImage, size = DETECT_SIZE): { data: Uint8Array; scale: number } {
  const scale = Math.min(1, size / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale))
  const data = new Uint8Array(size * size * 3)
  // Nearest-neighbour is plenty here: the source is already a downscaled preview.
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor(y / scale))
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x / scale))
      const s = (sy * img.width + sx) * 3, d = (y * size + x) * 3
      data[d] = img.data[s]!; data[d + 1] = img.data[s + 1]!; data[d + 2] = img.data[s + 2]!
    }
  }
  return { data, scale }
}

async function onnxEngine(): Promise<FaceEngine> {
  const ort = (await import('onnxruntime-node')).default
  ort.env.logLevel = 'error'
  // One thread each: face work is a background chore that must not fight thumbnailing for the CPU.
  const opts = { executionProviders: ['cpu'], logSeverityLevel: 3, intraOpNumThreads: 1, interOpNumThreads: 1 } as const
  const detector = await ort.InferenceSession.create(modelPath(MODELS[0]!), opts)
  const embedder = await ort.InferenceSession.create(modelPath(MODELS[1]!), opts)
  return {
    async detect(img) {
      const { data, scale } = letterbox(img)
      const input = new ort.Tensor('float32', toBgrPlanar(data, DETECT_SIZE, DETECT_SIZE), [1, 3, DETECT_SIZE, DETECT_SIZE])
      const out = await detector.run({ [detector.inputNames[0]!]: input })
      const faces = nms(decodeYunet(out as never, DETECT_SIZE, DETECT_SIZE, MIN_SCORE))
      // Back to the caller's pixels, dropping anything that sits in the black padding.
      return faces
        .filter((f) => f.x + f.width / 2 < img.width * scale && f.y + f.height / 2 < img.height * scale)
        .map((f) => ({
          x: f.x / scale, y: f.y / scale, width: f.width / scale, height: f.height / scale, score: f.score,
          landmarks: f.landmarks.map(([x, y]) => [x / scale, y / scale] as [number, number]),
        }))
    },
    async embed(aligned) {
      const input = new ort.Tensor('float32', toBgrPlanar(aligned, ALIGNED_SIZE, ALIGNED_SIZE), [1, 3, ALIGNED_SIZE, ALIGNED_SIZE])
      const out = await embedder.run({ [embedder.inputNames[0]!]: input })
      return l2normalise(out[embedder.outputNames[0]!]!.data as Float32Array)
    },
    async close() {
      await detector.release?.().catch(() => {})
      await embedder.release?.().catch(() => {})
    },
  }
}

/** Two fixed orthonormal directions used by the test engine to turn a colour into a descriptor. */
function testBasis() {
  const a = new Float32Array(128), b = new Float32Array(128)
  for (let i = 0; i < 128; i++) { a[i] = Math.sin(i * 1.7) ; b[i] = Math.cos(i * 0.9) }
  const na = l2normalise(a)
  let dot = 0
  for (let i = 0; i < 128; i++) dot += na[i]! * b[i]!
  for (let i = 0; i < 128; i++) b[i]! -= dot * na[i]!
  return [na, l2normalise(b)] as const
}

/**
 * Stand-in used by the tests (PHOTOX_FACE_ENGINE=fake): every picture has one face in the middle, and
 * its descriptor is the hue of that area placed on a circle, so two pictures of the same colour match
 * exactly and different colours do not. Enough to exercise assignment, clustering, corrections and
 * every route without a 38 MB download. Never available in production.
 */
export function testEngine(): FaceEngine {
  const [ba, bb] = testBasis()
  return {
    async detect(img) {
      const w = img.width * 0.5, h = img.height * 0.5
      const x = img.width * 0.25, y = img.height * 0.25
      return [{
        x, y, width: w, height: h, score: 0.99,
        landmarks: [
          [x + w * 0.33, y + h * 0.4], [x + w * 0.67, y + h * 0.4], [x + w * 0.5, y + h * 0.58],
          [x + w * 0.37, y + h * 0.78], [x + w * 0.63, y + h * 0.78],
        ],
      }]
    },
    async embed(aligned) {
      let r = 0, g = 0, b = 0
      const n = aligned.length / 3
      for (let i = 0; i < n; i++) { r += aligned[i * 3]!; g += aligned[i * 3 + 1]!; b += aligned[i * 3 + 2]! }
      r /= n; g /= n; b /= n
      const theta = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b)
      const v = new Float32Array(128)
      for (let i = 0; i < 128; i++) v[i] = ba[i]! * Math.cos(theta) + bb[i]! * Math.sin(theta)
      return l2normalise(v)
    },
    async close() {},
  }
}

let engine: Promise<FaceEngine> | null = null

export function faceEngine(): Promise<FaceEngine> {
  if (!engine) {
    engine = process.env.PHOTOX_FACE_ENGINE === 'fake' && !config.isProd
      ? Promise.resolve(testEngine())
      : onnxEngine().catch((e) => { engine = null; throw e })
  }
  return engine
}

/** Drop the loaded sessions (People switched off, models deleted). */
export async function releaseEngine() {
  const e = engine
  engine = null
  if (e) await e.then((x) => x.close()).catch(() => {})
}

export const usingTestEngine = () => process.env.PHOTOX_FACE_ENGINE === 'fake' && !config.isProd
