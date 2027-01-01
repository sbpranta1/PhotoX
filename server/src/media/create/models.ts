/**
 * Models behind the Create tab's AI parts, all small ONNX files run on this server's CPU:
 *
 * - Depth Anything V2 Small (Apache-2.0), 8-bit: how far away each part of a photo is, for Cinematic photos.
 * - AnimeGANv2 Hayao and Shinkai (Apache-2.0): the two anime Remix styles.
 * - AnimeGANv3 Portrait Sketch (Apache-2.0): the Ink Remix style.
 *
 * About 48 MB together. Fetched once when an admin switches "AI creations" on, pinned to one commit and
 * checked against its SHA-256 before use, the same rules as the People and Smart search models. Pencil,
 * Watercolor, collages, movies and animations need no model at all.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from '../../config'

export type CreateModelKey = 'depth' | 'hayao' | 'shinkai' | 'sketch'
export type CreateModelSpec = { key: CreateModelKey; file: string; url: string; sha256: string; bytes: number; licence: string; source: string }

const HF = () => process.env.PHOTOX_CREATE_MODEL_BASE ?? 'https://huggingface.co'
const spec = (key: CreateModelKey, repo: string, commit: string, path: string, sha256: string, bytes: number): CreateModelSpec => ({
  key, file: path.split('/').pop()!, url: `${HF()}/${repo}/resolve/${commit}/${path}`, sha256, bytes, licence: 'Apache-2.0', source: `https://huggingface.co/${repo}`,
})

export const CREATE_MODELS: readonly CreateModelSpec[] = [
  spec('depth', 'onnx-community/depth-anything-v2-small', '4472b7362082ad9968fee890ca0f1e5aca36b93d', 'onnx/model_quantized.onnx',
    'fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d', 27_258_801),
  spec('hayao', 'vumichien/AnimeGANv2_Hayao', 'f84714b47ad2c7e930c5f3d5dff58fe91659be95', 'AnimeGANv2_Hayao.onnx',
    '5a84ca468f3c4fd891fe8c883a3a507ed3e463f4f059985735f6449dae7590b5', 8_649_739),
  spec('shinkai', 'vumichien/AnimeGANv2_Shinkai', '14924f86716b32dc451808a538d75669eb590660', 'AnimeGANv2_Shinkai.onnx',
    '4b57475c2bdc71348a52e6d495abc9e346242619fdb0e519a2957c7c7885c4bb', 8_649_278),
  spec('sketch', 'vumichien/AnimeGANv3_PortraitSketch', 'd182aad75a4598105cb5f50d32a08a627b622b81', 'AnimeGANv3_PortraitSketch.onnx',
    'da6d3c7680bf934019b58253a6ceb2c28e99e88e103701a4103f905efba0f09d', 4_235_032),
]

export const createModelDir = () => join(config.dataDir, 'models', 'create')
export const createModelPath = (key: CreateModelKey) => join(createModelDir(), CREATE_MODELS.find((m) => m.key === key)!.file)
export const createModelStatus = { downloading: false, error: null as string | null, lastDownloadAt: null as string | null }

const sha256Of = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')
const verified = new Set<string>()

export async function verifyCreateModel(m: CreateModelSpec): Promise<boolean> {
  const p = join(createModelDir(), m.file)
  const st = await stat(p).catch(() => null)
  if (!st || st.size !== m.bytes) return false
  const key = `${p}:${st.mtimeMs}`
  if (verified.has(key)) return true
  const ok = sha256Of(await readFile(p)) === m.sha256
  if (ok) verified.add(key)
  return ok
}

export async function createModelReady(key: CreateModelKey) {
  return verifyCreateModel(CREATE_MODELS.find((m) => m.key === key)!)
}

export async function createModelsReady(): Promise<boolean> {
  for (const m of CREATE_MODELS) if (!(await verifyCreateModel(m))) return false
  return true
}

export const createModelReport = () => Promise.all(CREATE_MODELS.map(async (m) => ({
  key: m.key, file: m.file, licence: m.licence, source: m.source, bytes: m.bytes, present: await verifyCreateModel(m),
})))

/** Fetch whatever is missing; verified files are left alone, so this is safe to re-run. */
export async function downloadCreateModels(progress?: (p: Record<string, unknown>) => Promise<void>) {
  createModelStatus.downloading = true
  createModelStatus.error = null
  try {
    await mkdir(createModelDir(), { recursive: true })
    for (const m of CREATE_MODELS) {
      if (await verifyCreateModel(m)) continue
      await progress?.({ step: `Downloading ${m.file} (${Math.max(1, Math.round(m.bytes / 1024 / 1024))} MB, ${m.licence})` })
      const res = await fetch(m.url, { signal: AbortSignal.timeout(900_000) })
      if (!res.ok) throw new Error(`Download failed (${res.status}) for ${m.file}`)
      const buf = Buffer.from(await res.arrayBuffer())
      const got = sha256Of(buf)
      if (got !== m.sha256) throw new Error(`${m.file} does not match its published checksum (expected ${m.sha256}, got ${got}) - refusing to use it`)
      const p = join(createModelDir(), m.file)
      await writeFile(p + '.part', buf)
      await rename(p + '.part', p)
    }
    createModelStatus.lastDownloadAt = new Date().toISOString()
  } catch (e: any) {
    const msg = String(e?.message ?? e)
    createModelStatus.error = e?.code === 'EACCES' || e?.code === 'EPERM'
      ? `${msg}. PhotoX runs as uid 1000 and cannot write there; on the host run: sudo chown -R 1000:1000 <your data folder>/models, then switch AI creations off and on`
      : msg
    throw e
  } finally {
    createModelStatus.downloading = false
  }
}

export async function deleteCreateModels() {
  for (const m of CREATE_MODELS) {
    const p = join(createModelDir(), m.file)
    await rm(p, { force: true })
    await rm(p + '.part', { force: true })
  }
  verified.clear()
  createModelStatus.lastDownloadAt = null
}
