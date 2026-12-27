import sharp, { type Sharp } from 'sharp'
import { rgbaToThumbHash } from 'thumbhash'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'
import { absPath, getLocation } from '../lib/storage'
import { geocodeAsset } from './geocode'
import { releaseFiles } from '../lib/blobs'
import { FFMPEG_HTTP_INPUT, withPlainUrl } from '../lib/plainserve'
import { getSettings } from '../lib/settings'
import { readStored, storedSize } from '../lib/stored'
import { config } from '../config'
import { fail } from '../lib/errors'
import { applyEdits, EditsSchema, isIdentity, writeWebp } from './edits'
import { demuxerFor } from './mime'

sharp.cache(false)
sharp.concurrency(Math.max(1, Math.floor(navigator.hardwareConcurrency / 2)))

export const THUMB = { maxWidth: 1440, maxHeight: 480, quality: 76 }
export const PREVIEW = { max: 2048, quality: 82 }

export const derivativePaths = (a: Pick<Asset, 'id' | 'ownerId'>) => {
  const base = `thumbs/${a.ownerId}/${a.id.slice(0, 2)}/${a.id}`
  return { thumb: `${base}-thumb.webp`, preview: `${base}-preview.webp` }
}

/** Edited renders get a new name every time, so a cached old version is never shown and nothing shared is overwritten. */
export const editedPaths = (a: Pick<Asset, 'id' | 'ownerId'>, version: number) => {
  const base = `thumbs/${a.ownerId}/${a.id.slice(0, 2)}/${a.id}-e${version.toString(36)}`
  return { thumb: `${base}-thumb.webp`, preview: `${base}-preview.webp` }
}

/** Which stored image to serve for a grid tile or the viewer. `original` skips the edited version. */
export function derivativeFor(a: Asset, size: 'thumb' | 'preview', original = false): string | null {
  const t = original ? null : a.editedThumbPath, p = original ? null : a.editedPreviewPath
  return size === 'preview' ? (p ?? a.previewPath ?? t ?? a.thumbPath) : (t ?? a.thumbPath ?? p ?? a.previewPath)
}

/** (Re)render the edited thumbnail and preview from the original, or drop them when there are no edits. */
export async function renderEdits(assetId: string) {
  const [a] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!a || a.type !== 'image') return
  const old = [a.editedThumbPath, a.editedPreviewPath]
  const e = a.edits ? EditsSchema.parse(a.edits) : null
  if (!e || isIdentity(e)) {
    await db.update(schema.assets).set({ edits: null, editedAt: null, editedThumbPath: null, editedPreviewPath: null, updatedAt: new Date() }).where(eq(schema.assets.id, a.id))
    await releaseFiles(a.storageLocationId, old)
    return
  }
  const loc = await getLocation(a.storageLocationId)
  const img = await loadImage(absPath(loc, a.originalPath), a.mimeType)
  const edited = await applyEdits(img, e, PREVIEW.max)
  const p = editedPaths(a, Date.now())
  await writeWebp(edited, absPath(loc, p.preview), { width: PREVIEW.max, height: PREVIEW.max }, PREVIEW.quality)
  await writeWebp(edited, absPath(loc, p.thumb), { width: THUMB.maxWidth, height: THUMB.maxHeight }, THUMB.quality)
  await db.update(schema.assets).set({ editedThumbPath: p.thumb, editedPreviewPath: p.preview, editedAt: new Date(), updatedAt: new Date() }).where(eq(schema.assets.id, a.id))
  await releaseFiles(a.storageLocationId, old)
}

async function decodeHeic(buf: Buffer, maxPixels: number): Promise<Sharp> {
  const decode = (await import('heic-decode')).default as any
  const { width, height, data } = await decode({ buffer: buf })
  if (width * height > maxPixels) throw new Error(`Image is too large (${width}x${height})`)
  return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } })
}

/** One frame of a video as JPEG bytes. ffmpeg reads the encrypted file through the loopback decryptor. */
async function extractVideoFrame(src: string, mime: string): Promise<Buffer | null> {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg) return null
  const demuxer = demuxerFor(mime)
  return withPlainUrl(src, async (url) => {
    for (const ss of ['1', '0']) {
      const p = Bun.spawn([ffmpeg, '-v', 'error', ...FFMPEG_HTTP_INPUT, '-ss', ss, ...(demuxer ? ['-f', demuxer] : []), '-i', url,
        '-frames:v', '1', '-q:v', '2', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], { stdout: 'pipe', stderr: 'ignore' })
      const out = Buffer.from(await new Response(p.stdout).arrayBuffer())
      if ((await p.exited) === 0 && out.length > 0) return out
    }
    return null
  })
}

/** Largest picture we agree to decode (admin setting): stops "decompression bomb" files from eating all memory. */
export async function maxImagePixels(): Promise<number> {
  return Math.round((await getSettings()).security.maxImageMegapixels * 1_000_000)
}

/**
 * Decrypt a whole original into memory, refusing files above PHOTOX_MAX_DECODE_MB so one huge upload
 * cannot run the server out of memory.
 */
export async function tooLargeToDecode(path: string): Promise<number | null> {
  const size = await storedSize(path)
  return size !== null && size > config.maxDecodeBytes ? size : null
}

async function readOriginal(path: string): Promise<Buffer> {
  const size = await tooLargeToDecode(path)
  if (size !== null) {
    fail(413, 'TOO_LARGE_TO_DECODE', `This original is ${Math.round(size / 1024 / 1024)} MB, above the ${Math.round(config.maxDecodeBytes / 1024 / 1024)} MB limit for opening pictures in memory (PHOTOX_MAX_DECODE_MB). It is stored safely and can be downloaded.`)
  }
  return readStored(path, config.maxDecodeBytes)
}

/** Read a stored (encrypted) original and open it. */
export async function loadImage(path: string, mime: string): Promise<Sharp> {
  return openImage(await readOriginal(path), mime)
}

/** Open an image as an auto-oriented sharp pipeline. Falls back to HEIC wasm decoder and embedded RAW previews. */
export async function openImage(src: Buffer, mime: string, maxPixels?: number): Promise<Sharp> {
  const isHeic = mime === 'image/heic' || mime === 'image/heif'
  const limit = maxPixels ?? await maxImagePixels()
  try {
    const img = sharp(src, { failOn: 'none', limitInputPixels: limit, animated: false })
    await img.metadata()
    // probe decode (HEVC-coded HEIC fails here with prebuilt libvips)
    await img.clone().resize(8, 8).raw().toBuffer()
    return img.rotate()
  } catch (e) {
    if (isHeic) return decodeHeic(src, limit) // libheif already applies rotation
    const exifr = (await import('exifr')).default
    const thumb = await exifr.thumbnail(src).catch(() => undefined)
    if (thumb) return sharp(Buffer.from(thumb), { limitInputPixels: limit }).rotate()
    throw e
  }
}

/** 64-bit difference hash: robust to resizing/re-encoding, used to find look-alike photos. */
export async function dHash(img: Sharp): Promise<string> {
  const px = await img.clone().greyscale().resize(9, 8, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer()
  let hex = ''
  for (let y = 0; y < 8; y++) {
    let byte = 0
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (px[y * 9 + x]! > px[y * 9 + x + 1]! ? 1 : 0)
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** Recompute just the look-alike hash from the stored preview (cheap backfill). */
export async function hashAsset(assetId: string) {
  const [a] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!a || a.type !== 'image' || !a.previewPath) return
  const loc = await getLocation(a.storageLocationId)
  const phash = await dHash(sharp(await readStored(absPath(loc, a.previewPath), 64 * 1024 * 1024)))
  await db.update(schema.assets).set({ phash }).where(eq(schema.assets.id, a.id))
}

export async function processAsset(assetId: string) {
  const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!asset) return
  const loc = await getLocation(asset.storageLocationId)
  const src = absPath(loc, asset.originalPath)
  const paths = derivativePaths(asset)
  const thumbAbs = absPath(loc, paths.thumb), previewAbs = absPath(loc, paths.preview)

  let img: Sharp | null = null
  let original: Buffer | null = null
  const limit = await maxImagePixels()
  if (asset.type === 'image') {
    const tooBig = await tooLargeToDecode(src)
    if (tooBig === null) {
      original = await readOriginal(src)
      img = await openImage(original, asset.mimeType, limit)
    } else {
      // Kept and downloadable, shown as a placeholder tile (same as a video without ffmpeg).
      console.warn(`[process] ${asset.id}: ${Math.round(tooBig / 1024 / 1024)} MB is above PHOTOX_MAX_DECODE_MB, no thumbnail made`)
    }
  } else {
    const frame = await extractVideoFrame(src, asset.mimeType)
    if (frame) img = sharp(frame, { limitInputPixels: limit })
  }

  if (!asset.city) await geocodeAsset(asset).catch((e) => console.warn('[geocode]', e?.message ?? e))
  if (!img) {
    // No ffmpeg: video is still playable, the UI shows a placeholder tile.
    await db.update(schema.assets).set({ status: 'ready', updatedAt: new Date() }).where(eq(schema.assets.id, asset.id))
    return
  }

  {
    const preview = await writeWebp(img, previewAbs, { width: PREVIEW.max, height: PREVIEW.max }, PREVIEW.quality)
    await writeWebp(img, thumbAbs, { width: THUMB.maxWidth, height: THUMB.maxHeight }, THUMB.quality)
    const small = await img.clone().resize({ width: 100, height: 100, fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const hash = rgbaToThumbHash(small.info.width, small.info.height, small.data)
    const phash = asset.type === 'image' ? await dHash(img) : null

    // Full-resolution oriented dimensions: scale preview ratio up to original size when we know it.
    let width = asset.width, height = asset.height
    if (asset.type === 'image') {
      const m = await sharp(original!, { failOn: 'none', limitInputPixels: limit }).metadata().catch(() => null)
      if (m?.width && m.height) {
        const swap = (m.orientation ?? 1) >= 5
        width = swap ? m.height : m.width
        height = swap ? m.width : m.height
      } else {
        width = preview.width; height = preview.height
      }
      // HEIC decoded via wasm: trust preview orientation
      if ((preview.width > preview.height) !== ((width ?? 0) > (height ?? 0)) && preview.width !== preview.height) {
        ;[width, height] = [height, width]
      }
    } else if (!width || !height) {
      width = preview.width; height = preview.height
    }

    await db.update(schema.assets).set({
      thumbPath: paths.thumb, previewPath: paths.preview, width, height,
      thumbhash: Buffer.from(hash).toString('base64'), phash, status: 'ready', updatedAt: new Date(),
    }).where(eq(schema.assets.id, asset.id))
    // Reprocessing a row that borrowed another row's thumbnails: let go of the old ones.
    await releaseFiles(asset.storageLocationId, [asset.thumbPath, asset.previewPath].filter((p) => p !== paths.thumb && p !== paths.preview))
    if (asset.edits) await renderEdits(asset.id)
  }
}

export async function markFailed(assetId: string) {
  await db.update(schema.assets).set({ status: 'failed', updatedAt: new Date() }).where(eq(schema.assets.id, assetId))
}
