/**
 * The Smart search model: OpenAI's CLIP ViT-B/32 (MIT licence), as the ONNX export published by
 * Xenova on Hugging Face. Fetched once when an admin turns Smart search on, kept under
 * <dataDir>/models/clip, pinned to one commit and checked against its SHA-256 before use - the same
 * rules as the face models (media/faces/models.ts). An offline server can get the same files by hand.
 *
 * Image side: the full-precision vision model, which runs on the CPU and on an NVIDIA GPU alike.
 * Text side: the 8-bit text model, a quarter of the size; it only ever turns one search into a vector.
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { config } from '../../config'

export type SmartModelSpec = {
  key: 'vision' | 'text' | 'vocab' | 'merges'
  file: string
  url: string
  sha256: string
  bytes: number
  licence: string
  source: string
}

const COMMIT = '6b7c523703ae26e39be4b03774966f8571c7f523'
const base = () => `${process.env.PHOTOX_SMART_MODEL_BASE ?? 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve'}/${COMMIT}`
const SOURCE = 'https://huggingface.co/Xenova/clip-vit-base-patch32'

/** Bumped when the model changes: stored vectors of another model are useless and are redone. */
export const MODEL_ID = 'clip-vit-b32-openai'

export const SMART_MODELS: readonly SmartModelSpec[] = [
  { key: 'vision', file: 'vision_model.onnx', url: `${base()}/onnx/vision_model.onnx`, sha256: 'fd6e1402a588279d1723c7534d4bcba5bc0b14b47dfab0e46f8c47b8270d7d40', bytes: 351_685_709, licence: 'MIT', source: SOURCE },
  { key: 'text', file: 'text_model_quantized.onnx', url: `${base()}/onnx/text_model_quantized.onnx`, sha256: '73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a', bytes: 64_504_507, licence: 'MIT', source: SOURCE },
  { key: 'vocab', file: 'vocab.json', url: `${base()}/vocab.json`, sha256: '5047b556ce86ccaf6aa22b3ffccfc52d391ea4accdab9c2f2407da5b742d4363', bytes: 862_328, licence: 'MIT', source: SOURCE },
  { key: 'merges', file: 'merges.txt', url: `${base()}/merges.txt`, sha256: '9fd691f7c8039210e0fced15865466c65820d09b63988b0174bfe25de299051a', bytes: 524_619, licence: 'MIT', source: SOURCE },
]

export const smartModelDir = () => join(config.dataDir, 'models', 'clip')
export const smartModelPath = (key: SmartModelSpec['key']) => join(smartModelDir(), SMART_MODELS.find((m) => m.key === key)!.file)

export const smartModelStatus = { downloading: false, error: null as string | null, lastDownloadAt: null as string | null }

const sha256Of = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')
/** Verified files, so the check (hashing 350 MB) runs once per process, not on every search. */
const verified = new Set<string>()

export async function verifySmartModel(m: SmartModelSpec): Promise<boolean> {
  const p = join(smartModelDir(), m.file)
  const st = await stat(p).catch(() => null)
  if (!st || st.size !== m.bytes) { verified.delete(p); return false }
  const key = `${p}:${st.mtimeMs}`
  if (verified.has(key)) return true
  const ok = sha256Of(await readFile(p)) === m.sha256
  if (ok) verified.add(key)
  return ok
}

export async function smartModelsReady(): Promise<boolean> {
  for (const m of SMART_MODELS) if (!(await verifySmartModel(m))) return false
  return true
}

export async function smartModelReport() {
  return Promise.all(SMART_MODELS.map(async (m) => ({
    key: m.key, file: m.file, licence: m.licence, source: m.source, bytes: m.bytes, present: await verifySmartModel(m),
  })))
}

async function fetchModel(m: SmartModelSpec) {
  const res = await fetch(m.url, { signal: AbortSignal.timeout(1_800_000) })
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${m.file}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const got = sha256Of(buf)
  if (got !== m.sha256) throw new Error(`${m.file} does not match its published checksum (expected ${m.sha256}, got ${got}) - refusing to use it`)
  const p = join(smartModelDir(), m.file)
  await writeFile(p + '.part', buf)
  await rename(p + '.part', p)
}

/** Fetch whatever is missing; verified files are left alone, so this is safe to re-run. */
export async function downloadSmartModels(progress?: (p: Record<string, unknown>) => Promise<void>) {
  smartModelStatus.downloading = true
  smartModelStatus.error = null
  try {
    await mkdir(smartModelDir(), { recursive: true })
    for (const m of SMART_MODELS) {
      if (await verifySmartModel(m)) continue
      await progress?.({ step: `Downloading ${m.file} (${Math.max(1, Math.round(m.bytes / 1024 / 1024))} MB, ${m.licence})` })
      await fetchModel(m)
    }
    smartModelStatus.lastDownloadAt = new Date().toISOString()
  } catch (e: any) {
    const msg = String(e?.message ?? e)
    // The usual cause: a folder under data/ made by root (by hand or by an old installer) that PhotoX (uid 1000) cannot write.
    smartModelStatus.error = e?.code === 'EACCES' || e?.code === 'EPERM'
      ? `${msg}. PhotoX runs as uid 1000 and cannot write there; on the host run: sudo chown -R 1000:1000 <your data folder>/models, then press Index missing photos`
      : msg
    throw e
  } finally {
    smartModelStatus.downloading = false
  }
}

export async function deleteSmartModels() {
  for (const m of SMART_MODELS) {
    const p = join(smartModelDir(), m.file)
    await rm(p, { force: true })
    await rm(p + '.part', { force: true })
  }
  verified.clear()
  smartModelStatus.lastDownloadAt = null
  smartModelStatus.error = null
}
