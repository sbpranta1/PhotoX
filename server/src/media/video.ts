import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, readlink, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { releaseFiles } from '../lib/blobs'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'
import { absPath, getLocation } from '../lib/storage'
import { getSettings, type HwAccel, type TranscodeSettings } from '../lib/settings'
import { encryptFile } from '../lib/cryptfile'
import { FFMPEG_HTTP_INPUT, plainUrl } from '../lib/plainserve'
import { config } from '../config'
import { demuxerFor } from './mime'

export const ffmpegPath = () => Bun.which('ffmpeg')
export const ffprobePath = () => Bun.which('ffprobe')

export const encodedPath = (a: Pick<Asset, 'id' | 'ownerId'>) => `encoded/${a.ownerId}/${a.id.slice(0, 2)}/${a.id}.mp4`

export type VideoProbe = {
  format: string
  durationSec: number
  bitRate: number
  video: { codec: string; profile?: string; pixFmt: string; width: number; height: number; rotation: number; bitRate: number; fps: number; transfer?: string; primaries?: string } | null
  audio: { codec: string; channels: number; bitRate: number } | null
}

/** ffmpeg/ffprobe input options for one of our loopback URLs, with the container forced. */
export const urlInputArgs = (demuxer?: string) => [...FFMPEG_HTTP_INPUT, ...(demuxer ? ['-f', demuxer] : [])]

/** Probe a video. `input` is normally a plainserve URL (files are encrypted on disk). */
export async function probeVideo(input: string, demuxer?: string): Promise<VideoProbe | null> {
  const ffprobe = ffprobePath()
  if (!ffprobe) return null
  const pre = /^https?:/.test(input) ? urlInputArgs(demuxer) : []
  const p = Bun.spawn([ffprobe, '-v', 'quiet', ...pre, '-print_format', 'json', '-show_format', '-show_streams', input], { stdout: 'pipe', stderr: 'ignore' })
  const text = await new Response(p.stdout).text()
  if ((await p.exited) !== 0) return null
  try {
    const info = JSON.parse(text)
    const vs = (info.streams ?? []).find((s: any) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
    const as = (info.streams ?? []).find((s: any) => s.codec_type === 'audio')
    const rot = Number(vs?.tags?.rotate ?? vs?.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? 0)
    const [fn, fd] = String(vs?.avg_frame_rate ?? '0/1').split('/').map(Number)
    return {
      format: String(info.format?.format_name ?? ''),
      durationSec: Number(info.format?.duration) || 0,
      bitRate: Number(info.format?.bit_rate) || 0,
      video: vs ? {
        codec: vs.codec_name, profile: vs.profile, pixFmt: vs.pix_fmt ?? '', width: vs.width, height: vs.height,
        rotation: ((Math.round(rot) % 360) + 360) % 360, bitRate: Number(vs.bit_rate) || 0, fps: fd ? fn / fd : 0,
        transfer: vs.color_transfer, primaries: vs.color_primaries,
      } : null,
      audio: as ? { codec: as.codec_name, channels: Number(as.channels) || 0, bitRate: Number(as.bit_rate) || 0 } : null,
    }
  } catch {
    return null
  }
}

const WEB_CONTAINERS = /(^|,)(mov|mp4|m4a|3gp|3g2|mj2|webm|matroska)(,|$)/
const WEB_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac'])
export const isHdr = (p: VideoProbe) => p.video?.transfer === 'smpte2084' || p.video?.transfer === 'arib-std-b67'

/** Displayed size after rotation. */
export function displaySize(p: VideoProbe) {
  const v = p.video!
  const swap = v.rotation === 90 || v.rotation === 270
  return { width: swap ? v.height : v.width, height: swap ? v.width : v.height }
}

/** Decide whether a video needs a browser-friendly copy. Returns the reason, or null if the original is fine. */
export function transcodeReason(p: VideoProbe, s: TranscodeSettings): string | null {
  if (s.policy === 'disabled' || !p.video) return null
  if (s.policy === 'all') return 'policy: transcode all videos'
  const v = p.video
  const webm = p.format.includes('webm')
  const codecOk = v.codec === 'h264' ? !webm : (v.codec === 'vp9' || v.codec === 'av1' || v.codec === 'vp8') ? webm : false
  if (!WEB_CONTAINERS.test(p.format)) return `container ${p.format} is not playable in browsers`
  if (!codecOk) return `video codec ${v.codec} is not playable in every browser`
  if (!/^(yuv420p|yuvj420p|nv12)$/.test(v.pixFmt)) return `pixel format ${v.pixFmt} (10-bit or 4:2:2) is not widely supported`
  if (p.audio && !WEB_AUDIO.has(p.audio.codec)) return `audio codec ${p.audio.codec} is not playable in browsers`
  if (s.policy === 'optimal') {
    const { width, height } = displaySize(p)
    if (s.resolution !== 'original' && Math.min(width, height) > Number(s.resolution)) return `larger than ${s.resolution}p`
    const cap = parseBitrate(s.maxBitrate)
    if (cap && p.bitRate > cap * 1.5) return `bitrate ${Math.round(p.bitRate / 1e6)} Mbps is above the ${s.maxBitrate} cap`
  }
  return null
}

export function parseBitrate(v: string): number {
  const m = v.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/)
  if (!m) return 0
  return Number(m[1]) * (m[2].toLowerCase() === 'm' ? 1e6 : m[2].toLowerCase() === 'k' ? 1e3 : 1)
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

/** Output size: shorter side capped at the target resolution, never upscaled, always even. */
export function targetSize(width: number, height: number, resolution: TranscodeSettings['resolution']) {
  const short = Math.min(width, height)
  const target = resolution === 'original' ? short : Math.min(short, Number(resolution))
  const f = target / short
  return { width: even(width * f), height: even(height * f) }
}

export type EncodePlan = { label: string; accel: HwAccel; hwDecode: boolean; args: string[] }

const ENCODERS: Record<HwAccel, Record<TranscodeSettings['videoCodec'], string>> = {
  none: { h264: 'libx264', hevc: 'libx265' },
  vaapi: { h264: 'h264_vaapi', hevc: 'hevc_vaapi' },
  qsv: { h264: 'h264_qsv', hevc: 'hevc_qsv' },
  nvenc: { h264: 'h264_nvenc', hevc: 'hevc_nvenc' },
  amf: { h264: 'h264_amf', hevc: 'hevc_amf' },
  v4l2m2m: { h264: 'h264_v4l2m2m', hevc: 'hevc_v4l2m2m' },
}
export const encoderFor = (accel: HwAccel, codec: TranscodeSettings['videoCodec']) => ENCODERS[accel][codec]

const NV_PRESET: Record<string, string> = { ultrafast: 'p1', superfast: 'p2', veryfast: 'p3', faster: 'p3', fast: 'p4', medium: 'p5', slow: 'p6', slower: 'p7', veryslow: 'p7' }
const AMF_QUALITY: Record<string, string> = { ultrafast: 'speed', superfast: 'speed', veryfast: 'speed', faster: 'speed', fast: 'balanced', medium: 'balanced', slow: 'quality', slower: 'quality', veryslow: 'quality' }

export type BuildInput = { input: string; inputArgs?: string[]; output: string; probe: VideoProbe; settings: TranscodeSettings; accel: HwAccel; hwDecode: boolean }

/**
 * Build the ffmpeg argument list (without the ffmpeg binary itself). Pure function so it can be unit tested.
 * Full GPU path decodes, scales and encodes on the GPU. The hybrid path decodes on the CPU (needed for rotated
 * or HDR sources, and for codecs the GPU can't decode), then uploads frames to the GPU encoder.
 */
export function buildTranscodeArgs({ input, inputArgs = [], output, probe, settings: s, accel, hwDecode }: BuildInput): string[] {
  const disp = displaySize(probe)
  const out = targetSize(disp.width, disp.height, s.resolution)
  const hdr = isHdr(probe) && s.tonemap !== 'disabled'
  // GPU decode can't apply rotation or our software tonemap, so those sources decode on the CPU.
  const gpuDecode = hwDecode && accel !== 'none' && accel !== 'amf' && accel !== 'v4l2m2m' && probe.video!.rotation === 0 && !hdr
  const enc = encoderFor(accel, s.videoCodec)
  const a: string[] = ['-nostdin', '-y', '-hide_banner', '-v', 'error', '-progress', 'pipe:1', '-nostats']
  const swFilters: string[] = []
  if (hdr) swFilters.push(`zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=${s.tonemap}:desat=0,zscale=t=bt709:m=bt709:r=tv`)
  const needScale = out.width !== disp.width || out.height !== disp.height
  let vf: string

  switch (accel) {
    case 'vaapi': {
      a.push('-init_hw_device', `vaapi=va:${s.device || '/dev/dri/renderD128'}`, '-filter_hw_device', 'va')
      if (gpuDecode) a.push('-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi')
      a.push(...inputArgs, '-i', input)
      vf = gpuDecode
        ? `scale_vaapi=w=${out.width}:h=${out.height}:format=nv12`
        : [...swFilters, needScale ? `scale=${out.width}:${out.height}:flags=bicubic` : '', 'format=nv12', 'hwupload'].filter(Boolean).join(',')
      break
    }
    case 'qsv': {
      // Linux: derive the QSV device from a VAAPI render node (same as Jellyfin).
      if (s.device) a.push('-init_hw_device', `vaapi=va:${s.device}`, '-init_hw_device', 'qsv=hw@va')
      else a.push('-init_hw_device', 'qsv=hw')
      a.push('-filter_hw_device', 'hw')
      if (gpuDecode) a.push('-hwaccel', 'qsv', '-hwaccel_device', 'hw', '-hwaccel_output_format', 'qsv')
      a.push(...inputArgs, '-i', input)
      vf = gpuDecode
        ? `scale_qsv=w=${out.width}:h=${out.height}:format=nv12`
        : [...swFilters, needScale ? `scale=${out.width}:${out.height}:flags=bicubic` : '', 'format=nv12', 'hwupload=extra_hw_frames=64'].filter(Boolean).join(',')
      break
    }
    case 'nvenc': {
      const gpu = /^\d+$/.test(s.device) ? s.device : '0'
      if (gpuDecode) a.push('-hwaccel', 'cuda', '-hwaccel_device', gpu, '-hwaccel_output_format', 'cuda')
      a.push(...inputArgs, '-i', input)
      vf = gpuDecode
        ? `scale_cuda=w=${out.width}:h=${out.height}:format=yuv420p`
        : [...swFilters, needScale ? `scale=${out.width}:${out.height}:flags=bicubic` : '', 'format=yuv420p'].filter(Boolean).join(',')
      break
    }
    default: {
      a.push(...inputArgs, '-i', input)
      vf = [...swFilters, needScale ? `scale=${out.width}:${out.height}:flags=lanczos` : '', accel === 'none' ? 'format=yuv420p' : 'format=nv12'].filter(Boolean).join(',')
    }
  }

  a.push('-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '0', '-vf', vf, '-c:v', enc)
  const cap = parseBitrate(s.maxBitrate)
  const q = String(s.quality)
  switch (accel) {
    case 'none':
      a.push('-preset', s.preset, '-crf', q)
      if (s.videoCodec === 'hevc') a.push('-x265-params', 'log-level=error')
      if (s.videoCodec === 'h264') a.push('-profile:v', 'high')
      if (s.threads > 0) a.push('-threads', String(s.threads))
      if (cap) a.push('-maxrate', String(cap), '-bufsize', String(cap * 2))
      break
    case 'vaapi':
      if (cap) a.push('-rc_mode', 'VBR', '-b:v', String(Math.round(cap * 0.8)), '-maxrate', String(cap), '-bufsize', String(cap * 2))
      else a.push('-rc_mode', 'CQP', '-qp', q)
      break
    case 'qsv':
      a.push('-preset', s.preset === 'ultrafast' || s.preset === 'superfast' ? 'veryfast' : s.preset === 'slower' ? 'slow' : s.preset)
      if (cap) a.push('-b:v', String(Math.round(cap * 0.8)), '-maxrate', String(cap), '-bufsize', String(cap * 2))
      else a.push('-global_quality', q)
      break
    case 'nvenc':
      a.push('-preset', NV_PRESET[s.preset] ?? 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', q, '-b:v', '0')
      if (cap) a.push('-maxrate', String(cap), '-bufsize', String(cap * 2))
      break
    case 'amf':
      a.push('-quality', AMF_QUALITY[s.preset] ?? 'balanced', '-rc', 'cqp', '-qp_i', q, '-qp_p', q, '-qp_b', q)
      break
    case 'v4l2m2m':
      a.push('-b:v', String(cap || Math.max(2e6, out.width * out.height * 4)))
      break
  }
  if (s.videoCodec === 'hevc') a.push('-tag:v', 'hvc1')
  else a.push('-tag:v', 'avc1')
  // Keep AAC as-is; convert everything else to stereo AAC.
  if (probe.audio?.codec === 'aac') a.push('-c:a', 'copy')
  else a.push('-c:a', 'aac', '-b:a', s.audioBitrate || '128k', '-ac', '2')
  if (hdr || accel === 'none' || !gpuDecode) a.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709')
  a.push('-movflags', '+faststart', '-f', 'mp4', output)
  return a
}

/** Ordered attempts: full GPU, then CPU decode + GPU encode, then CPU only (if allowed). */
export function encodePlans(base: Omit<BuildInput, 'accel' | 'hwDecode'>): EncodePlan[] {
  const s = base.settings
  const plans: EncodePlan[] = []
  if (s.accel !== 'none') {
    if (s.hwDecode) plans.push({ label: `${s.accel} (GPU decode + encode)`, accel: s.accel, hwDecode: true, args: buildTranscodeArgs({ ...base, accel: s.accel, hwDecode: true }) })
    plans.push({ label: `${s.accel} (CPU decode, GPU encode)`, accel: s.accel, hwDecode: false, args: buildTranscodeArgs({ ...base, accel: s.accel, hwDecode: false }) })
    if (!s.fallbackToSoftware) return dedupe(plans)
  }
  plans.push({ label: 'software (CPU)', accel: 'none', hwDecode: false, args: buildTranscodeArgs({ ...base, accel: 'none', hwDecode: false }) })
  return dedupe(plans)
}
const dedupe = (p: EncodePlan[]) => p.filter((x, i) => p.findIndex((y) => y.args.join('\0') === x.args.join('\0')) === i)

export type RunResult = { ok: boolean; code: number; stderr: string; ms: number }

/** Run ffmpeg, reporting progress (0..1) from `-progress pipe:1`. */
export async function runFfmpeg(args: string[], durationSec: number, onProgress?: (f: number, speed: string | null) => void, timeoutMs = 6 * 3600_000): Promise<RunResult> {
  const ffmpeg = ffmpegPath()
  if (!ffmpeg) return { ok: false, code: -1, stderr: 'ffmpeg not found', ms: 0 }
  const t0 = Date.now()
  const p = Bun.spawn([ffmpeg, ...args], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
  const timer = setTimeout(() => p.kill(), timeoutMs)
  const errText = new Response(p.stderr).text()
  let buf = '', speed: string | null = null, last = 0
  const dec = new TextDecoder()
  for await (const chunk of p.stdout as ReadableStream<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true })
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      if (line.startsWith('speed=')) speed = line.slice(6)
      const m = line.match(/^out_time_(?:us|ms)=(\d+)/)
      if (m && durationSec > 0 && onProgress && Date.now() - last > 2000) {
        last = Date.now()
        onProgress(Math.min(1, Number(m[1]) / 1e6 / durationSec), speed)
      }
    }
  }
  const code = await p.exited
  clearTimeout(timer)
  const stderr = (await errText).trim().split('\n').slice(-25).join('\n')
  return { ok: code === 0, code, stderr, ms: Date.now() - t0 }
}

/** Job body: create (or skip) the browser-friendly rendition of one video. */
export async function transcodeAsset(assetId: string, progress: (p: Record<string, unknown>) => Promise<void>, force = false) {
  const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId))
  if (!asset || asset.type !== 'video') return
  if (!ffmpegPath()) { await progress({ skipped: 'ffmpeg is not installed' }); return }
  const loc = await getLocation(asset.storageLocationId)
  const src = absPath(loc, asset.originalPath)
  const demuxer = demuxerFor(asset.mimeType)
  // ffmpeg reads the decrypted original over loopback; nothing plain is written next to the library.
  const input = plainUrl(src)
  try {
    await transcodeFrom(asset, loc, input.url, demuxer, progress, force)
  } finally {
    input.release()
  }
}

async function transcodeFrom(asset: Asset, loc: Awaited<ReturnType<typeof getLocation>>, url: string, demuxer: string | undefined, progress: (p: Record<string, unknown>) => Promise<void>, force: boolean) {
  const s = (await getSettings()).transcode
  const probe = await probeVideo(url, demuxer)
  if (!probe?.video) { await progress({ skipped: 'no video stream found' }); return }
  const reason = force && s.policy !== 'disabled' ? 'forced' : transcodeReason(probe, s)
  const rel = encodedPath(asset)
  const outAbs = absPath(loc, rel)
  // Every row that shares this original (Duo, same file uploaded twice) shares the rendition too.
  const sameFile = and(eq(schema.assets.storageLocationId, asset.storageLocationId), eq(schema.assets.originalPath, asset.originalPath))!
  if (!reason) {
    // Original is fine: drop any stale rendition.
    if (asset.encodedVideoPath) {
      await db.update(schema.assets).set({ encodedVideoPath: null, updatedAt: new Date() }).where(sameFile)
      await releaseFiles(asset.storageLocationId, [asset.encodedVideoPath])
    }
    await progress({ skipped: 'original already plays in browsers' })
    return
  }
  await mkdir(dirname(outAbs), { recursive: true })
  // ffmpeg needs a seekable output for +faststart, so the encode lands in the private temp folder
  // (on tmpfs or the encrypted volume in the recommended setup) and is encrypted into place right after.
  await mkdir(config.plainTmpDir, { recursive: true, mode: 0o700 })
  const tmp = join(config.plainTmpDir, `${randomUUID()}.mp4`)
  const plans = encodePlans({ input: url, inputArgs: urlInputArgs(demuxer), output: tmp, probe, settings: s })
  const errors: string[] = []
  for (const plan of plans) {
    await progress({ percent: 0, method: plan.label, reason })
    const r = await runFfmpeg(plan.args, probe.durationSec, (f, speed) => { void progress({ percent: Math.round(f * 100), method: plan.label, speed, reason }) })
    if (r.ok && Bun.file(tmp).size > 0) {
      try { await encryptFile(tmp, outAbs) } finally { await rm(tmp, { force: true }) }
      const before = await db.select({ p: schema.assets.encodedVideoPath }).from(schema.assets).where(sameFile)
      await db.update(schema.assets).set({ encodedVideoPath: rel, updatedAt: new Date() }).where(sameFile)
      await releaseFiles(asset.storageLocationId, before.map((b) => b.p).filter((p) => p !== rel))
      await progress({ percent: 100, method: plan.label, reason, seconds: Math.round(r.ms / 1000) })
      return
    }
    await rm(tmp, { force: true })
    errors.push(`${plan.label}: ${r.stderr || `exit code ${r.code}`}`)
    console.warn(`[transcode] ${asset.id} ${plan.label} failed: ${r.stderr.split('\n').pop()}`)
  }
  const hint = errors.some((e) => /No space left on device/i.test(e))
    ? `\nThe temporary space (${config.plainTmpDir}) is full: raise PHOTOX_TMPFS_SIZE in .env, or lower the transcode resolution or quality.`
    : ''
  throw new Error(`All transcode attempts failed for ${basename(asset.originalPath)}${hint}\n${errors.join('\n\n')}`)
}

// ---------- Hardware detection (admin "Video transcoding" page) ----------

const VENDORS: Record<string, string> = { '0x1002': 'AMD', '0x8086': 'Intel', '0x10de': 'NVIDIA', '0x1af4': 'Virtio', '0x15ad': 'VMware' }

export type GpuDevice = { path: string; name: string; vendor: string | null; driver: string | null; kind: 'render' | 'card' | 'nvidia' }

export async function listGpuDevices(): Promise<GpuDevice[]> {
  const out: GpuDevice[] = []
  let entries: string[] = []
  try { entries = await readdir('/dev/dri') } catch { entries = [] }
  for (const e of entries.filter((n) => /^renderD\d+$/.test(n)).sort()) {
    const sys = `/sys/class/drm/${e}/device`
    const vendorId = (await readFile(`${sys}/vendor`, 'utf8').catch(() => '')).trim()
    const driver = await readlink(`${sys}/driver`).then((l) => basename(l)).catch(() => null)
    const vendor = VENDORS[vendorId] ?? (vendorId || null)
    out.push({ path: `/dev/dri/${e}`, name: [vendor, driver && `(${driver})`].filter(Boolean).join(' ') || e, vendor, driver, kind: 'render' })
  }
  const smi = Bun.which('nvidia-smi')
  if (smi) {
    const r = await runTool([smi, '-L'], 5000)
    for (const line of r.stdout.split('\n')) {
      const m = line.match(/^GPU (\d+): (.+?) \(UUID/)
      if (m) out.push({ path: m[1], name: m[2], vendor: 'NVIDIA', driver: 'nvidia', kind: 'nvidia' })
    }
  }
  return out
}

async function runTool(cmd: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
    const t = setTimeout(() => p.kill(), timeoutMs)
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
    const code = await p.exited
    clearTimeout(t)
    return { code, stdout, stderr }
  } catch (e: any) {
    return { code: -1, stdout: '', stderr: String(e?.message ?? e) }
  }
}

export type VaInfo = { available: boolean; driver: string | null; decode: string[]; encode: string[]; error: string | null }

/** Ask libva what a render node can do (needs the `vainfo` tool). */
export async function vaInfo(device: string): Promise<VaInfo> {
  const bin = Bun.which('vainfo')
  if (!bin) return { available: false, driver: null, decode: [], encode: [], error: 'vainfo is not installed' }
  const r = await runTool([bin, '--display', 'drm', '--device', device], 8000)
  const text = r.stdout + '\n' + r.stderr
  const driver = text.match(/Driver version:\s*(.+)/)?.[1]?.trim() ?? null
  const decode = new Set<string>(), encode = new Set<string>()
  for (const m of text.matchAll(/VAProfile(\w+)\s*:\s*VAEntrypoint(\w+)/g)) {
    const prof = m[1].replace(/^H264/, 'H.264 ').replace(/^HEVC/, 'HEVC ').replace(/^VP9/, 'VP9 ').replace(/^AV1/, 'AV1 ').trim()
    if (m[2] === 'VLD') decode.add(prof)
    if (m[2].startsWith('Enc')) encode.add(prof)
  }
  return { available: r.code === 0, driver, decode: [...decode], encode: [...encode], error: r.code === 0 ? null : (r.stderr.trim().split('\n').pop() ?? 'vainfo failed') }
}

export type FfmpegCaps = { found: boolean; version: string | null; hwaccels: string[]; encoders: string[] }
let capsCache: { at: number; v: FfmpegCaps } | null = null

export async function ffmpegCaps(): Promise<FfmpegCaps> {
  if (capsCache && Date.now() - capsCache.at < 60_000) return capsCache.v
  const bin = ffmpegPath()
  if (!bin) return { found: false, version: null, hwaccels: [], encoders: [] }
  const [ver, hw, enc] = await Promise.all([
    runTool([bin, '-hide_banner', '-version'], 5000),
    runTool([bin, '-hide_banner', '-hwaccels'], 5000),
    runTool([bin, '-hide_banner', '-encoders'], 5000),
  ])
  const wanted = new Set(Object.values(ENCODERS).flatMap((e) => Object.values(e)))
  const v: FfmpegCaps = {
    found: true,
    version: ver.stdout.match(/ffmpeg version (\S+)/)?.[1] ?? null,
    hwaccels: hw.stdout.split('\n').slice(1).map((s) => s.trim()).filter(Boolean),
    encoders: enc.stdout.split('\n').map((l) => l.trim().split(/\s+/)[1]).filter((n): n is string => !!n && wanted.has(n)),
  }
  capsCache = { at: Date.now(), v }
  return v
}

/** Encode a 3-second test pattern with the given settings to prove the GPU path works. */
export async function testAccel(s: TranscodeSettings): Promise<{ ok: boolean; ms: number; method: string; command: string; log: string }> {
  const bin = ffmpegPath()
  if (!bin) return { ok: false, ms: 0, method: s.accel, command: '', log: 'ffmpeg is not installed on the server' }
  const probe: VideoProbe = { format: 'lavfi', durationSec: 3, bitRate: 0, video: { codec: 'rawvideo', pixFmt: 'yuv420p', width: 1920, height: 1080, rotation: 0, bitRate: 0, fps: 30 }, audio: null }
  const args = buildTranscodeArgs({ input: 'testsrc2=size=1920x1080:rate=30:duration=3', output: '-', probe, settings: { ...s, resolution: '720' }, accel: s.accel, hwDecode: false })
  // Swap the file input for the synthetic source and discard the output.
  const i = args.indexOf('-i')
  args.splice(i, 0, '-f', 'lavfi')
  const outIdx = args.lastIndexOf('-')
  args.splice(outIdx - 1, 2, 'null', '-')
  const mi = args.indexOf('-map'); args.splice(mi, 4)
  const r = await runFfmpeg(args, 3, undefined, 60_000)
  return { ok: r.ok, ms: r.ms, method: s.accel === 'none' ? 'software (CPU)' : `${s.accel} (${encoderFor(s.accel, s.videoCodec)})`, command: ['ffmpeg', ...args].join(' '), log: r.stderr }
}
