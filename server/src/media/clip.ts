/**
 * Preview clips: a few silent seconds of each video, small enough to autoplay in the grid (like Google
 * Photos does for big video tiles and Live Photos). H.264 in MP4 with the index up front, so every phone
 * plays it straight from the first bytes. Stored encrypted next to the thumbnails.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'
import { encryptFile } from '../lib/cryptfile'
import { withPlainUrl } from '../lib/plainserve'
import { getSettings } from '../lib/settings'
import { absPath, getLocation } from '../lib/storage'
import { releaseFiles } from '../lib/blobs'
import { demuxerFor } from './mime'
import { displaySize, ffmpegPath, isHdr, probeVideo, runFfmpeg, sourceFps, tonemapFilter, urlInputArgs, type VideoProbe } from './video'

export const CLIP = { seconds: 3, short: 320, fps: 24, crf: 30 }

/** Marks a video whose clip could not be made, so it is not tried again on every start. */
export const NO_CLIP = ''

export const clipPathFor = (a: Pick<Asset, 'id' | 'ownerId'>) => `thumbs/${a.ownerId}/${a.id.slice(0, 2)}/${a.id}-clip.mp4`

/**
 * Which seconds to use. A Live Photo's motion half is already short and its start is the moment itself,
 * so it plays from the beginning. Longer videos skip the first tenth (often a shaky start or a black frame).
 */
export function clipWindow(durationSec: number, motion = false): { start: number; length: number } {
  if (!(durationSec > 0)) return { start: 0, length: CLIP.seconds }
  if (motion || durationSec <= CLIP.seconds + 1) return { start: 0, length: Math.min(CLIP.seconds, durationSec) }
  const start = Math.max(0, Math.min(durationSec * 0.1, durationSec - CLIP.seconds))
  return { start: Math.round(start * 100) / 100, length: CLIP.seconds }
}

/** Shorter side CLIP.short at most, both sides even (H.264 needs that), never larger than the source. */
export function clipSize(width: number, height: number) {
  const short = Math.min(width, height)
  const k = short > CLIP.short ? CLIP.short / short : 1
  const even = (n: number) => Math.max(2, Math.round((n * k) / 2) * 2)
  return { width: even(width), height: even(height) }
}

type ClipInput = { input: string; inputArgs?: string[]; output: string; probe: VideoProbe; tonemap: string; motion?: boolean }

/** ffmpeg arguments (without the binary). Pure, so it can be unit tested. ffmpeg's autorotate turns the picture upright first. */
export function buildClipArgs({ input, inputArgs = [], output, probe, tonemap, motion = false }: ClipInput): string[] {
  const disp = displaySize(probe)
  const out = clipSize(disp.width, disp.height)
  const { start, length } = clipWindow(probe.durationSec, motion)
  const hdr = isHdr(probe) && tonemap !== 'disabled'
  const src = sourceFps(probe)
  const fps = Math.min(CLIP.fps, Math.round(src))
  const vf = [src > CLIP.fps + 0.5 ? `fps=${fps}` : '', `scale=${out.width}:${out.height}:flags=bilinear`, hdr ? tonemapFilter(tonemap) : '', 'format=yuv420p']
    .filter(Boolean).join(',')
  return [
    '-nostdin', '-y', '-hide_banner', '-v', 'error', '-nostats',
    ...(start > 0 ? ['-ss', start.toFixed(2)] : []),
    ...inputArgs, '-i', input,
    '-t', length.toFixed(2), '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1',
    '-vf', vf,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(CLIP.crf), '-profile:v', 'main', '-pix_fmt', 'yuv420p',
    '-g', String(fps * 2), '-threads', '2',
    ...(hdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : []),
    '-movflags', '+faststart', '-f', 'mp4', output,
  ]
}

export type ClipResult = 'made' | 'exists' | 'skipped' | 'failed'

/**
 * Make the clip for one video. `final` says this is the last try: only then is a failure remembered
 * (NO_CLIP) so it is not retried forever. Before that the job throws and the queue tries again,
 * because a timeout or a stalled read is often gone a minute later. `force` tries a remembered one again.
 */
export async function makeClip(assetId: string, force = false, final = true): Promise<ClipResult> {
  const [a] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!a || a.type !== 'video' || a.status !== 'ready' || a.deletedAt) return 'skipped'
  if (a.clipPath !== null && !force) return 'exists'
  if (!ffmpegPath()) return 'skipped'
  const loc = await getLocation(a.storageLocationId)
  const rel = clipPathFor(a)
  const dst = absPath(loc, rel)
  const tmp = absPath(loc, `.tmp/clip-${a.id}-${randomBytes(4).toString('hex')}.mp4`)
  const demuxer = demuxerFor(a.mimeType)
  const { transcode } = await getSettings()
  await mkdir(dirname(tmp), { recursive: true })
  try {
    const ok = await withPlainUrl(absPath(loc, a.originalPath), async (url) => {
      const probe = await probeVideo(url, demuxer)
      if (!probe?.video) return false
      const args = buildClipArgs({ input: url, inputArgs: urlInputArgs(demuxer), output: tmp, probe, tonemap: transcode.tonemap, motion: a.isLiveMotion })
      const r = await runFfmpeg(args, 0, undefined, 180_000)
      if (!r.ok) console.warn(`[clip] ${a.id}: ${r.stderr.split('\n').pop() ?? `exit ${r.code}`}`)
      return r.ok
    }, 300_000)
    if (!ok || !((await stat(tmp).catch(() => null))?.size)) {
      if (final) await db.update(schema.assets).set({ clipPath: NO_CLIP }).where(eq(schema.assets.id, a.id))
      return 'failed'
    }
    await mkdir(dirname(dst), { recursive: true })
    await encryptFile(tmp, dst)
    // Rows that share this video (Duo, the same upload twice) can use the same clip.
    await db.update(schema.assets).set({ clipPath: rel }).where(and(eq(schema.assets.storageLocationId, a.storageLocationId),
      eq(schema.assets.originalPath, a.originalPath), or(eq(schema.assets.id, a.id), isNull(schema.assets.clipPath))))
    if (a.clipPath && a.clipPath !== rel) await releaseFiles(a.storageLocationId, [a.clipPath])
    return 'made'
  } finally {
    await rm(tmp, { force: true })
  }
}

/** Videos that have never had a clip made, newest first (what people scroll past first). */
export async function videosWithoutClip(limit?: number) {
  const q = db.select({ id: schema.assets.id }).from(schema.assets)
    .where(and(eq(schema.assets.type, 'video'), eq(schema.assets.status, 'ready'), isNull(schema.assets.clipPath), isNull(schema.assets.deletedAt)))
    .orderBy(desc(schema.assets.takenAt))
  return limit ? q.limit(limit) : q
}
