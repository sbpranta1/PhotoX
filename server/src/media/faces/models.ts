/**
 * The two face models, fetched once when an admin turns People on and kept under <dataDir>/models.
 *
 * Both come from OpenCV Zoo under licences that allow any use, which is why they are the ones PhotoX
 * ships with: YuNet is MIT, SFace is Apache-2.0. (The popular InsightFace "buffalo" models are
 * research-only, so they are deliberately not an option.) Every download is pinned to one commit and
 * checked against its SHA-256 before it is used; an admin on a machine with no internet access can put
 * the same two files in the folder by hand instead.
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { config } from '../../config'

export type ModelSpec = {
  key: 'detector' | 'embedder'
  file: string
  url: string
  sha256: string
  bytes: number
  licence: string
  source: string
}

/** The pinned files. `PHOTOX_FACE_MODEL_BASE` swaps the host (air-gapped mirrors, tests). */
export const MODELS: readonly ModelSpec[] = [
  {
    key: 'detector',
    file: 'face_detection_yunet_2023mar.onnx',
    url: `${process.env.PHOTOX_FACE_MODEL_BASE ?? 'https://github.com/opencv/opencv_zoo/raw'}/f12e12798e8314f7c074a6656816c048dcc95b7a/models/face_detection_yunet/face_detection_yunet_2023mar.onnx`,
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    bytes: 232_589,
    licence: 'MIT',
    source: 'OpenCV Zoo - YuNet (face detection)',
  },
  {
    key: 'embedder',
    file: 'face_recognition_sface_2021dec.onnx',
    url: `${process.env.PHOTOX_FACE_MODEL_BASE ?? 'https://github.com/opencv/opencv_zoo/raw'}/ba91a3b91d00d76e86540d4013f944bd6b514e39/models/face_recognition_sface/face_recognition_sface_2021dec.onnx`,
    sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    bytes: 38_696_353,
    licence: 'Apache-2.0',
    source: 'OpenCV Zoo - SFace (face recognition)',
  },
]

export const modelDir = () => join(config.dataDir, 'models')
export const modelPath = (m: ModelSpec) => join(modelDir(), m.file)

export const modelStatus = { downloading: false, error: null as string | null, lastDownloadAt: null as string | null }

const sha256Of = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')

/** True when the file is there and its bytes hash to the pinned value. */
export async function verifyModel(m: ModelSpec): Promise<boolean> {
  const p = modelPath(m)
  const st = await stat(p).catch(() => null)
  if (!st || st.size !== m.bytes) return false
  return sha256Of(await readFile(p)) === m.sha256
}

export async function modelsReady(): Promise<boolean> {
  for (const m of MODELS) if (!(await verifyModel(m))) return false
  return true
}

/** Which models are present and verified (for the admin page). */
export async function modelReport() {
  return Promise.all(MODELS.map(async (m) => ({
    key: m.key, file: m.file, licence: m.licence, source: m.source, bytes: m.bytes, present: await verifyModel(m),
  })))
}

async function fetchModel(m: ModelSpec) {
  const res = await fetch(m.url, { signal: AbortSignal.timeout(600_000) })
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${m.file}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const got = sha256Of(buf)
  if (got !== m.sha256) throw new Error(`${m.file} does not match its published checksum (expected ${m.sha256}, got ${got}) - refusing to use it`)
  const p = modelPath(m)
  await writeFile(p + '.part', buf)
  await rename(p + '.part', p)
}

/** Fetch whatever is missing. Already-verified files are left alone, so this is safe to re-run. */
export async function downloadModels(progress?: (p: Record<string, unknown>) => Promise<void>) {
  modelStatus.downloading = true
  modelStatus.error = null
  try {
    await mkdir(modelDir(), { recursive: true })
    for (const m of MODELS) {
      if (await verifyModel(m)) continue
      await progress?.({ step: `Downloading ${m.file} (${Math.round(m.bytes / 1024 / 1024)} MB, ${m.licence})` })
      await fetchModel(m)
    }
    modelStatus.lastDownloadAt = new Date().toISOString()
  } catch (e: any) {
    modelStatus.error = String(e?.message ?? e)
    throw e
  } finally {
    modelStatus.downloading = false
  }
}

export async function deleteModels() {
  for (const m of MODELS) {
    await rm(modelPath(m), { force: true })
    await rm(modelPath(m) + '.part', { force: true })
  }
  modelStatus.lastDownloadAt = null
  modelStatus.error = null
}
