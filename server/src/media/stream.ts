/**
 * Videos are converted while someone watches, never at upload time.
 *
 * The player first asks GET /assets/{id}/playback. If the device can play the original and the connection
 * is good enough, it plays the original file as it is. Otherwise it plays an HLS stream made here on the fly:
 *
 *   master.m3u8          one entry per quality (1080p, 720p, ...), so the player can step down on a slow link
 *   {q}/index.m3u8       a complete VOD playlist, written up front from the duration (fixed SEG_SEC segments)
 *   {q}/{n}.ts           segment n. ffmpeg makes it on demand; a seek far ahead restarts ffmpeg right there
 *
 * Because every segment starts at exactly n * SEG_SEC (forced keyframes, -output_ts_offset), segments from
 * different ffmpeg runs line up. Settings are read when a run starts, so a new GPU or quality applies to the
 * very next segment. ffmpeg is paused when it is far ahead of the viewer and stopped when nobody watches.
 * Segments live in the private temp folder (tmpfs in the Docker setup) and are deleted when the session ends.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Subprocess } from 'bun'
import { config } from '../config'
import type { Asset } from '../db/schema'
import { plainUrl, withPlainUrl } from '../lib/plainserve'
import { getSettings, type TranscodeSettings } from '../lib/settings'
import { absPath, getLocation } from '../lib/storage'
import { demuxerFor } from './mime'
import { displaySize, encodePlans, exceedsOptimalCaps, ffmpegPath, isHdr, parseBitrate, probeVideo, streamFps, targetSize, transcodeReason, urlInputArgs, type VideoProbe } from './video'

export const SEG_SEC = 4
const LADDER = [2160, 1440, 1080, 720, 480, 360]
/** Nobody asked for a segment this long: stop ffmpeg (made segments stay for a quick resume). */
const IDLE_STOP_MS = 45_000
/** ...and this long: forget the session and delete its files. */
const IDLE_DROP_MS = 10 * 60_000
/** Pause ffmpeg when it is this many segments ahead of the newest request, resume below RESUME_AHEAD. */
const PAUSE_AHEAD = 10
const RESUME_AHEAD = 5
/** A request at most this far past what ffmpeg has made waits for it instead of restarting ffmpeg. */
const NEAR = 4
const WAIT_MS = 45_000
/** Segments further behind the viewer than this are deleted to keep the temp folder small. */
const KEEP_BEHIND = 15

export class StreamError extends Error {
  constructor(public status: 404 | 409 | 500 | 503, message: string) { super(message) }
}

// ---------- Probing (cached: the same file is asked about for every playlist) ----------

const probes = new Map<string, Promise<VideoProbe | null>>()
const sourceKey = (a: Pick<Asset, 'storageLocationId' | 'originalPath'>) => `${a.storageLocationId}:${a.originalPath}`

export function probeAsset(a: Asset): Promise<VideoProbe | null> {
  const key = sourceKey(a)
  const hit = probes.get(key)
  if (hit) { probes.delete(key); probes.set(key, hit); return hit }
  const p = (async () => {
    const loc = await getLocation(a.storageLocationId)
    return withPlainUrl(absPath(loc, a.originalPath), (url) => probeVideo(url, demuxerFor(a.mimeType)), 120_000)
  })()
  probes.set(key, p)
  // A failed probe is not remembered, so the next request tries again.
  p.then((r) => { if (!r) probes.delete(key) }, () => probes.delete(key))
  while (probes.size > 500) probes.delete(probes.keys().next().value!)
  return p
}

// ---------- What can be offered ----------

export type Rendition = { id: string; width: number; height: number; bitrate: number }

const videoSeconds = (p: VideoProbe) => {
  const v = p.video?.durationSec
  return v && v > 0 && (!p.durationSec || v < p.durationSec + 1) ? v : p.durationSec
}
export const segmentCount = (p: VideoProbe) => Math.max(1, Math.ceil(Math.max(0, videoSeconds(p) - 0.1) / SEG_SEC))

/** Bitrate for one rendition: about 5 Mbps at 1080p30, scaled by picture size, never above the source or the admin cap. */
/** Frame rate of the rendition whose shorter side is `short` (media/video.ts streamFps). */
const rendFps = (p: VideoProbe, s: TranscodeSettings, short: number) => streamFps(p, short, isHdr(p) && s.tonemap !== 'disabled')

function bitrateFor(p: VideoProbe, width: number, height: number, s: TranscodeSettings) {
  let br = 5_000_000 * Math.pow((width * height) / (1920 * 1080), 0.75) * (rendFps(p, s, Math.min(width, height)) > 40 ? 1.4 : 1)
  const cap = parseBitrate(s.maxBitrate)
  if (cap) br = Math.min(br, cap)
  const src = p.video?.bitRate || p.bitRate
  if (src > 0) br = Math.min(br, Math.max(400_000, src * 1.1))
  return Math.max(300_000, Math.round(br / 1000) * 1000)
}

/** One rendition for a requested height (the id is the height of the shorter side, like "720"). */
export function rendition(p: VideoProbe, s: TranscodeSettings, id: string): Rendition | null {
  if (!p.video || !/^\d{3,4}$/.test(id)) return null
  const d = displaySize(p)
  const short = Math.min(d.width, d.height)
  const h = Number(id)
  if (h < 144 || h > short) return null
  const { width, height } = targetSize(d.width, d.height, id as TranscodeSettings['resolution'])
  return { id, width, height, bitrate: bitrateFor(p, width, height, s) }
}

/** Qualities offered for a video: the target resolution (or the source size if smaller), and up to three steps down. */
export function renditions(p: VideoProbe, s: TranscodeSettings): Rendition[] {
  if (!p.video) return []
  const d = displaySize(p)
  const short = Math.min(d.width, d.height)
  const top = s.resolution === 'original' ? short : Math.min(short, Number(s.resolution))
  const ids = [top, ...LADDER.filter((h) => h < top && h >= 360)].slice(0, 4)
  return ids.map((h) => rendition(p, s, String(h))).filter((r): r is Rendition => !!r)
}

/** RFC 6381 codec string for MediaSource/canPlayType, or null when browsers can't be asked about it. */
export function codecString(p: VideoProbe): string | null {
  const v = p.video
  if (!v) return null
  let vc: string | null = null
  const prof = (v.profile ?? '').toLowerCase()
  if (v.codec === 'h264') vc = `avc1.${prof.includes('baseline') ? '42E0' : prof === 'main' ? '4D40' : prof.includes('high 10') ? '6E00' : prof.includes('4:2:2') ? '7A00' : prof.includes('4:4:4') ? 'F400' : '6400'}${v.height * v.width > 2_100_000 ? '33' : '28'}`
  else if (v.codec === 'hevc') vc = prof.includes('10') || /10le|p010/.test(v.pixFmt) ? 'hvc1.2.4.L153.B0' : 'hvc1.1.6.L153.B0'
  else if (v.codec === 'vp9') vc = /10le/.test(v.pixFmt) ? 'vp09.02.51.10' : 'vp09.00.51.08'
  else if (v.codec === 'av1') vc = /10le/.test(v.pixFmt) ? 'av01.0.13M.10' : 'av01.0.13M.08'
  else if (v.codec === 'vp8') vc = 'vp8'
  if (!vc) return null
  if (!p.audio) return vc
  const ac = ({ aac: 'mp4a.40.2', mp3: 'mp4a.6B', opus: 'opus', vorbis: 'vorbis', flac: 'flac', ac3: 'ac-3', eac3: 'ec-3' } as Record<string, string>)[p.audio.codec]
  // An audio codec this map doesn't know is rare (Apple ALAC, PCM): still give the video codec, so canPlayType
  // isn't refused outright over the one part of the string that's unsure.
  return ac ? `${vc},${ac}` : vc
}

/** Container type to ask the browser about. */
export function playbackMime(a: Pick<Asset, 'mimeType'>, p: VideoProbe): string {
  if (/webm/.test(a.mimeType)) return 'video/webm'
  if (/matroska/.test(a.mimeType) || (/matroska/.test(p.format) && !/webm/.test(a.mimeType))) return 'video/x-matroska'
  if (/(^|,)(mov|mp4|m4a|3gp|3g2)(,|$)/.test(p.format)) return 'video/mp4'
  return a.mimeType
}

export type PlaybackInfo = {
  policy: TranscodeSettings['policy']
  /** Admin wants the converted stream here even if the original would play: "every video", or "too large" and it is. */
  preferStream: boolean
  original: { mime: string; codecs: string | null; width: number; height: number; durationSec: number; bitrate: number; hdr: boolean; compatible: boolean; reason: string | null }
  stream: { available: boolean; qualities: Rendition[] }
}

export async function playbackInfo(a: Asset): Promise<PlaybackInfo> {
  const s = (await getSettings()).transcode
  const p = await probeAsset(a)
  if (!p?.video) {
    return { policy: s.policy, preferStream: false, original: { mime: a.mimeType, codecs: null, width: a.width ?? 0, height: a.height ?? 0, durationSec: (a.durationMs ?? 0) / 1000, bitrate: 0, hdr: false, compatible: true, reason: null }, stream: { available: false, qualities: [] } }
  }
  const d = displaySize(p)
  // Whether every browser could play the original as it is: informational only (the Playback schema says
  // the viewer should still ask their own browser, which plays HEVC and 10-bit more often than this admits).
  const reason = transcodeReason(p, { ...s, policy: 'required' })
  const available = s.policy !== 'disabled' && !!ffmpegPath()
  // Force the stream only when the admin asked for every video, or the file is bigger than their cap. A codec
  // or pixel format this check doesn't recognize is left to the viewer: their browser may well decode it, and
  // VideoPlayer falls back to the stream itself if the original fails or stalls.
  const preferStream = available && (s.policy === 'all' || (s.policy === 'optimal' && !!exceedsOptimalCaps(p, s)))
  return {
    policy: s.policy,
    preferStream,
    original: { mime: playbackMime(a, p), codecs: codecString(p), width: d.width, height: d.height, durationSec: videoSeconds(p), bitrate: p.bitRate || Math.round((a.sizeBytes * 8) / Math.max(1, videoSeconds(p))), hdr: isHdr(p), compatible: !reason, reason },
    stream: { available, qualities: available ? renditions(p, s) : [] },
  }
}

// ---------- Playlists ----------

const audioBits = (s: TranscodeSettings) => parseBitrate(s.audioBitrate) || 128_000

/** `viewer` ties one player's requests together, so two people watching the same video never share (and fight over) one conversion. */
export async function masterPlaylist(a: Asset, viewer: string): Promise<string> {
  const s = (await getSettings()).transcode
  const p = await requireStreamable(a, s)
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-INDEPENDENT-SEGMENTS']
  for (const r of renditions(p, s)) {
    const fps = rendFps(p, s, Number(r.id))
    const level = r.width * r.height > 2_100_000 ? (r.width * r.height > 3_700_000 ? '33' : '32') : fps > 40 ? '2A' : '28'
    const codecs = `avc1.6400${level}${p.audio ? ',mp4a.40.2' : ''}`
    const bw = Math.round((r.bitrate + (p.audio ? audioBits(s) : 0)) * 1.1)
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${bw},AVERAGE-BANDWIDTH=${Math.round(bw * 0.7)},RESOLUTION=${r.width}x${r.height},FRAME-RATE=${fps.toFixed(3)},CODECS="${codecs}"`, `${r.id}/index.m3u8?v=${viewer}`)
  }
  return lines.join('\n') + '\n'
}

export async function variantPlaylist(a: Asset, id: string, viewer: string): Promise<string> {
  const s = (await getSettings()).transcode
  const p = await requireStreamable(a, s)
  if (!rendition(p, s, id)) throw new StreamError(404, 'No such quality')
  const total = videoSeconds(p)
  const n = segmentCount(p)
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${SEG_SEC}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS']
  for (let i = 0; i < n; i++) {
    const len = i < n - 1 ? SEG_SEC : Math.max(0.1, total - i * SEG_SEC)
    lines.push(`#EXTINF:${len.toFixed(3)},`, `${i}.ts?v=${viewer}`)
  }
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n') + '\n'
}

async function requireStreamable(a: Asset, s: TranscodeSettings): Promise<VideoProbe> {
  if (s.policy === 'disabled') throw new StreamError(404, 'Video conversion is turned off on this server')
  if (!ffmpegPath()) throw new StreamError(503, 'ffmpeg is not installed on the server')
  const p = await probeAsset(a)
  if (!p?.video) throw new StreamError(404, 'This file has no video stream')
  return p
}

// ---------- Live sessions ----------

type Session = {
  key: string
  assetId: string
  /** The file and the player this session serves; one player only ever watches one quality at a time. */
  source: string
  viewer: string
  srcPath: string
  demuxer?: string
  probe: VideoProbe
  rend: Rendition
  segCount: number
  dir: string
  settings: TranscodeSettings
  fp: string
  /** Segments known to be complete on disk. */
  done: Set<number>
  proc: Subprocess | null
  /** Bumped whenever a run is started or stopped on purpose, so a stale exit handler does nothing. */
  runId: number
  runStart: number
  /** Where the last run that ended on its own stopped (the end of the video). */
  runEnd: number
  planIdx: number
  planLabel: string | null
  paused: boolean
  finished: boolean
  release: (() => void) | null
  lastSeg: number
  lastReq: number
  /** Segment requests waiting on this session right now. */
  waiting: number
  error: string | null
  /** When the last attempt failed for good: requests within FAIL_COOLDOWN_MS get the error instead of a new ffmpeg. */
  failedAt: number
  stderr: string
  startedAt: number
  /** The segment folder is ready (created fresh). Every caller awaits it before touching the session. */
  ready: Promise<void>
}

const FAIL_COOLDOWN_MS = 60_000

const sessions = new Map<string, Session>()
let ticker: ReturnType<typeof setInterval> | null = null
let ticking = false
const canPause = process.platform !== 'win32'

/** Settings that change the picture: a change starts a new ffmpeg run with them. */
const fingerprint = (s: TranscodeSettings) => JSON.stringify([s.accel, s.device, s.hwDecode, s.fallbackToSoftware, s.quality, s.preset, s.maxBitrate, s.audioBitrate, s.threads, s.tonemap])
const segFile = (dir: string, n: number) => join(dir, `s${String(n).padStart(5, '0')}.ts`)

async function getSession(a: Asset, id: string, viewer: string): Promise<Session> {
  const s = (await getSettings()).transcode
  const probe = await requireStreamable(a, s)
  const rend = rendition(probe, s, id)
  if (!rend) throw new StreamError(404, 'No such quality')
  const key = `${sourceKey(a)}/${id}/${viewer}`
  let sess = sessions.get(key)
  if (!sess) {
    const loc = await getLocation(a.storageLocationId)
    sess = {
      key, assetId: a.id, source: sourceKey(a), viewer, srcPath: absPath(loc, a.originalPath), demuxer: demuxerFor(a.mimeType), probe, rend, segCount: segmentCount(probe),
      dir: join(config.plainTmpDir, 'hls', createHash('sha1').update(key).digest('hex').slice(0, 20)),
      settings: s, fp: fingerprint(s), done: new Set(), proc: null, runId: 0, runStart: 0, runEnd: 0, planIdx: 0, planLabel: null, paused: false, finished: false,
      release: null, lastSeg: 0, lastReq: Date.now(), waiting: 0, error: null, failedAt: 0, stderr: '', startedAt: Date.now(), ready: Promise.resolve(),
    }
    const dir = sess.dir
    // Published at once so parallel requests (playlist + first segments) share it, but nobody uses it before the folder exists.
    sess.ready = rm(dir, { recursive: true, force: true }).then(() => mkdir(dir, { recursive: true, mode: 0o700 })).then(() => {})
    sessions.set(key, sess)
    ticker ??= setInterval(() => { void tick() }, 2000)
    try { await sess.ready } catch (e) { sessions.delete(key); throw e }
    return sess
  }
  await sess.ready
  if (sess.fp !== fingerprint(s)) {
    // The admin changed the GPU or quality: drop what was made with the old settings and use the new ones.
    stopRun(sess)
    for (const n of sess.done) await rm(segFile(sess.dir, n), { force: true })
    sess.done.clear()
    Object.assign(sess, { settings: s, fp: fingerprint(s), rend, planIdx: 0, error: null, failedAt: 0, finished: false })
  }
  return sess
}

/** Read ffmpeg's own playlist: every segment it lists is complete. Returns the next segment this run will write. */
async function refresh(sess: Session): Promise<number> {
  const text = await readFile(join(sess.dir, `run${sess.runId}.m3u8`), 'utf8').catch(() => '')
  let next = sess.runStart
  for (const m of text.matchAll(/^s(\d{5})\.ts$/gm)) {
    const n = Number(m[1])
    sess.done.add(n)
    if (n + 1 > next) next = n + 1
  }
  return next
}

function stopRun(sess: Session) {
  sess.runId++
  if (sess.proc) {
    try { sess.proc.kill('SIGKILL') } catch {}
    sess.proc = null
  }
  sess.paused = false
  sess.release?.(); sess.release = null
}

function signal(sess: Session, sig: 'SIGSTOP' | 'SIGCONT') {
  if (!canPause || !sess.proc) return
  try { sess.proc.kill(sig); sess.paused = sig === 'SIGSTOP' } catch {}
}

/**
 * Keep at most `concurrency` ffmpeg processes. Paused ones go first (their viewer has plenty buffered), then
 * the one whose viewer was quiet the longest. One that a viewer is waiting on right now is never stopped:
 * two viewers would otherwise keep stopping each other's conversion and neither would get a picture. In
 * that case the limit is briefly exceeded.
 */
function makeRoom(except: Session) {
  const limit = Math.max(1, except.settings.concurrency)
  const running = [...sessions.values()].filter((x) => x.proc && x !== except)
  const victims = running.filter((x) => !x.waiting).sort((a, b) => Number(b.paused) - Number(a.paused) || a.lastReq - b.lastReq)
  let n = running.length
  while (n >= limit && victims.length) { stopRun(victims.shift()!); n-- }
  // Everyone left is being waited on. Allow a little over the limit, never an unbounded number of ffmpegs.
  if (n >= limit + 2) throw new StreamError(503, 'Too many videos are being converted right now. Try again in a moment.')
}

async function startRun(sess: Session, from: number) {
  stopRun(sess)
  makeRoom(sess)
  const ffmpeg = ffmpegPath()
  if (!ffmpeg) throw new StreamError(503, 'ffmpeg is not installed on the server')
  const input = plainUrl(sess.srcPath, 24 * 3600_000)
  const runId = ++sess.runId
  const plans = encodePlans({
    input: input.url, inputArgs: urlInputArgs(sess.demuxer), output: join(sess.dir, `run${runId}.m3u8`), probe: sess.probe, settings: sess.settings,
    stream: { dir: sess.dir, height: Number(sess.rend.id), bitrate: sess.rend.bitrate, startSeg: from, segSec: SEG_SEC },
  })
  const plan = plans[Math.min(sess.planIdx, plans.length - 1)]!
  // Lower priority than the web server itself, so browsing stays snappy while the CPU converts.
  const nice = Bun.which('nice')
  const cmd = nice ? [nice, '-n', '10', ffmpeg, ...plan.args] : [ffmpeg, ...plan.args]
  const proc = Bun.spawn(cmd, { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' })
  Object.assign(sess, { proc, runStart: from, planLabel: plan.label, paused: false, finished: false, release: input.release, error: null })
  const errText = new Response(proc.stderr).text().catch(() => '')
  void proc.exited.then(async (code) => {
    const stderr = (await errText).trim().split('\n').slice(-15).join('\n')
    if (sess.runId !== runId) return // stopped or replaced on purpose
    sess.proc = null
    sess.release?.(); sess.release = null
    const next = await refresh(sess)
    if (code === 0) { sess.finished = true; sess.runEnd = next; return }
    sess.stderr = stderr
    console.warn(`[stream] ${sess.assetId} ${sess.rend.id}p ${plan.label} stopped (exit ${code}): ${stderr.split('\n').pop() ?? ''}`)
    // Nothing came out: try the next method (GPU decode -> CPU decode -> CPU encode).
    if (next === from && sess.planIdx < plans.length - 1) {
      sess.planIdx++
      await startRun(sess, from).catch((e) => { sess.error = String(e?.message ?? e); sess.failedAt = Date.now() })
    } else if (next === from) {
      sess.failedAt = Date.now()
      sess.error = /No space left on device/i.test(stderr)
        ? `The temporary space (${config.plainTmpDir}) is full. Raise PHOTOX_TMPFS_SIZE in .env.`
        : `Could not convert this video: ${stderr.split('\n').pop() || `ffmpeg exit code ${code}`}`
    }
  })
}

/** Path of segment n, making it first if needed. */
export async function segment(a: Asset, id: string, n: number, viewer: string): Promise<string> {
  const sess = await getSession(a, id, viewer)
  if (!Number.isInteger(n) || n < 0 || n >= sess.segCount) throw new StreamError(404, 'No such segment')
  sess.lastReq = Date.now()
  sess.lastSeg = n
  // The player switched quality: the conversion it left behind is of no use to anyone, so it stops now
  // instead of running on for IDLE_STOP_MS. Its finished segments stay, for a quick switch back.
  for (const o of sessions.values()) if (o !== sess && o.proc && !o.waiting && o.source === sess.source && o.viewer === sess.viewer) stopRun(o)
  const deadline = Date.now() + WAIT_MS
  let started = false
  sess.waiting++
  try {
  for (;;) {
    if (sess.proc) await refresh(sess)
    if (sess.done.has(n)) break
    if (!sess.proc && sess.error) {
      // After a failure, answer with the error for a while instead of starting ffmpeg again for every retry.
      if (started || Date.now() - sess.failedAt < FAIL_COOLDOWN_MS) throw new StreamError(500, sess.error)
      sess.planIdx = 0
      sess.error = null
    }
    if (sess.proc) {
      const next = await refresh(sess)
      // ffmpeg is running and will reach n soon: wait. Otherwise (a seek) start over at n.
      if (n >= sess.runStart && n - next <= NEAR) { if (sess.paused) signal(sess, 'SIGCONT') }
      else if (!started) { await startRun(sess, n); started = true }
    } else {
      // The video really ends before n (the segment count from the duration was a little high).
      if (sess.finished && sess.runStart <= n && n >= sess.runEnd) throw new StreamError(404, 'No such segment')
      // Once started, a gap with no process is the switch to the next method (GPU -> CPU): keep waiting.
      if (!started) { await startRun(sess, n); started = true }
    }
    if (Date.now() > deadline) throw new StreamError(503, 'The video is still being converted. Try again in a moment.')
    await Bun.sleep(150)
  }
  } finally { sess.waiting-- }
  // Keep the temp folder small: segments well behind the viewer go (a seek back simply makes them again).
  for (const old of sess.done) if (old < n - KEEP_BEHIND) { sess.done.delete(old); void rm(segFile(sess.dir, old), { force: true }) }
  return segFile(sess.dir, n)
}

async function tick() {
  if (ticking) return
  ticking = true
  try { await tickOnce() } finally { ticking = false }
}

async function tickOnce() {
  const now = Date.now()
  for (const sess of [...sessions.values()]) {
    if (sessions.get(sess.key) !== sess) continue
    const idle = now - sess.lastReq
    if (idle > IDLE_DROP_MS) { dropSession(sess); continue }
    if (!sess.proc) continue
    if (idle > IDLE_STOP_MS) { stopRun(sess); continue }
    const next = await refresh(sess)
    const ahead = next - 1 - sess.lastSeg
    if (!sess.paused && ahead > PAUSE_AHEAD) signal(sess, 'SIGSTOP')
    else if (sess.paused && ahead < RESUME_AHEAD) signal(sess, 'SIGCONT')
  }
  if (!sessions.size && ticker) { clearInterval(ticker); ticker = null }
}

function dropSession(sess: Session) {
  stopRun(sess)
  sessions.delete(sess.key)
  void rm(sess.dir, { recursive: true, force: true })
}

/** Stop every conversion (vault locked). */
export async function stopAllStreams() {
  for (const sess of [...sessions.values()]) dropSession(sess)
  await rm(join(config.plainTmpDir, 'hls'), { recursive: true, force: true }).catch(() => {})
}

/** Settings changed: stop running conversions. The next segment a player asks for uses the new settings. */
export function restartStreams() {
  for (const sess of sessions.values()) stopRun(sess)
}

/** For the admin dashboard. */
export function streamStatus() {
  return [...sessions.values()].map((s) => ({
    assetId: s.assetId, quality: `${s.rend.id}p`, method: s.planLabel, state: (s.proc ? (s.paused ? 'paused' : 'converting') : s.error ? 'failed' : 'idle') as 'paused' | 'converting' | 'failed' | 'idle',
    segment: s.lastSeg, segments: s.segCount, idleSec: Math.round((Date.now() - s.lastReq) / 1000),
  }))
}
