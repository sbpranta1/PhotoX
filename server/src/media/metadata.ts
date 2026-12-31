import exifr from 'exifr'
import { FFMPEG_HTTP_INPUT } from '../lib/plainserve'
import { appleContentId } from './makernote'

export type MediaMeta = {
  takenAt?: string // local wall-clock "YYYY-MM-DD HH:MM:SS"
  tzOffsetMin?: number
  width?: number
  height?: number
  durationMs?: number
  latitude?: number
  longitude?: number
  cameraMake?: string
  cameraModel?: string
  lensModel?: string
  fNumber?: number
  exposureTime?: string
  iso?: number
  focalLength?: number
  orientation?: number
  /** Apple ContentIdentifier: the same value on both halves of a Live Photo (see media/live.ts). */
  contentId?: string
  exif?: Record<string, unknown>
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Format a Date as local wall-clock time for a given UTC offset (minutes east of UTC). */
export function wallClock(d: Date, offsetMin: number): string {
  const t = new Date(d.getTime() + offsetMin * 60_000)
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`
}

function parseExifDate(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (!m || +m[1] < 1900 || m[1] === '0000') return undefined
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`
}

function parseOffset(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.match(/^([+-])(\d{2}):?(\d{2})$/)
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : undefined
}

function formatExposure(v: unknown): string | undefined {
  if (typeof v !== 'number' || v <= 0) return undefined
  return v >= 1 ? `${+v.toFixed(1)}` : `1/${Math.round(1 / v)}`
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.replace(/\0/g, '').trim() : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Array.isArray(v) && typeof v[0] === 'number' ? v[0] : undefined)

/**
 * exifr (7.1.x) refuses any HEIC/AVIF whose leading `ftyp` box is longer than 50 bytes. iPhones on iOS 18
 * and later list more compatible brands (`MiHB MiHA heix MiHE MiPr ... tmap`), which makes it 52+, so every
 * modern iPhone photo came back with no EXIF at all: no date, camera, place or Live Photo identifier.
 *
 * The fix keeps every byte offset in the file valid: the ftyp box is rewritten as a short one naming just
 * the brand exifr looks for, and the bytes it gave up become a `free` box of the same total size.
 */
export function exifReadable(buf: Buffer): Buffer {
  if (buf.length < 32 || buf.toString('latin1', 4, 8) !== 'ftyp') return buf
  const size = buf.readUInt32BE(0)
  if (size <= 50 || size > 4096 || size > buf.length) return buf
  const brands = [buf.toString('latin1', 8, 12)]
  for (let o = 16; o + 4 <= size; o += 4) brands.push(buf.toString('latin1', o, o + 4))
  const brand = brands.includes('heic') ? 'heic' : brands.includes('avif') ? 'avif'
    : brands.some((b) => /^hei[cxms]$|^mif1$/.test(b)) ? 'heic' : null
  if (!brand) return buf
  const out = Buffer.from(buf)
  // ftyp: size 20, major brand, minor version 0, one compatible brand. Then free: the remaining bytes.
  out.writeUInt32BE(20, 0); out.write('ftyp', 4, 'latin1'); out.write(brand, 8, 'latin1')
  out.writeUInt32BE(0, 12); out.write(brand, 16, 'latin1')
  out.writeUInt32BE(size - 20, 20); out.write('free', 24, 'latin1')
  return out
}

/** EXIF from the start of an image (the caller passes a decrypted buffer; EXIF lives in the first few MB). */
export async function readImageMeta(input: Buffer): Promise<MediaMeta> {
  const buf = exifReadable(input)
  let raw: Record<string, any> | undefined
  try {
    raw = await exifr.parse(buf, {
      tiff: true, exif: true, gps: true, ifd1: false, xmp: false, icc: false, iptc: false, jfif: false, ihdr: true, makerNote: true,
      reviveValues: false, translateValues: false, translateKeys: true, mergeOutput: true,
    })
  } catch {
    raw = undefined
  }
  if (!raw) return {}
  let gps: { latitude?: number; longitude?: number } | undefined
  try { gps = await exifr.gps(buf) } catch { gps = undefined }

  const taken = parseExifDate(raw.DateTimeOriginal) ?? parseExifDate(raw.CreateDate) ?? parseExifDate(raw.ModifyDate)
  const meta: MediaMeta = {
    takenAt: taken,
    tzOffsetMin: parseOffset(raw.OffsetTimeOriginal) ?? parseOffset(raw.OffsetTime),
    width: num(raw.ExifImageWidth) ?? num(raw.ImageWidth),
    height: num(raw.ExifImageHeight) ?? num(raw.ImageHeight),
    cameraMake: str(raw.Make),
    cameraModel: str(raw.Model),
    lensModel: str(raw.LensModel),
    fNumber: num(raw.FNumber),
    exposureTime: formatExposure(raw.ExposureTime),
    iso: num(raw.ISO) ?? num(raw.ISOSpeedRatings),
    focalLength: num(raw.FocalLength),
    orientation: num(raw.Orientation),
    contentId: appleContentId(raw.makerNote),
  }
  if (gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude) && !(gps.latitude === 0 && gps.longitude === 0)) {
    meta.latitude = gps.latitude
    meta.longitude = gps.longitude
  }
  // Keep a compact, JSON-safe copy of the useful EXIF fields.
  const keep = ['Make', 'Model', 'LensModel', 'Software', 'DateTimeOriginal', 'OffsetTimeOriginal', 'ExposureTime', 'FNumber',
    'ISO', 'FocalLength', 'FocalLengthIn35mmFormat', 'Flash', 'WhiteBalance', 'ExposureProgram', 'MeteringMode', 'Orientation',
    'ExifImageWidth', 'ExifImageHeight', 'GPSAltitude']
  meta.exif = Object.fromEntries(keep.filter((k) => raw![k] !== undefined && (typeof raw![k] !== 'object' || Array.isArray(raw![k]))).map((k) => [k, raw![k]]))
  return meta
}

function parseIso6709(v: unknown): { latitude: number; longitude: number } | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/)
  return m ? { latitude: +m[1], longitude: +m[2] } : undefined
}

/** Video metadata via ffprobe. `input` is a plainserve URL; the container is forced so ffprobe never guesses. */
export async function readVideoMeta(input: string, fallbackOffsetMin: number, demuxer?: string): Promise<MediaMeta> {
  const ffprobe = Bun.which('ffprobe')
  if (!ffprobe) return {}
  try {
    const pre = /^https?:/.test(input) ? [...FFMPEG_HTTP_INPUT, ...(demuxer ? ['-f', demuxer] : [])] : []
    const p = Bun.spawn([ffprobe, '-v', 'quiet', ...pre, '-print_format', 'json', '-show_format', '-show_streams', input], { stdout: 'pipe', stderr: 'ignore' })
    const info = JSON.parse(await new Response(p.stdout).text())
    const tags: Record<string, string> = Object.fromEntries(Object.entries(info.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
    const vs = (info.streams ?? []).find((s: any) => s.codec_type === 'video')
    const meta: MediaMeta = {}
    if (vs) {
      const rotation = Math.abs(Number(vs.tags?.rotate ?? vs.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? 0))
      const swap = rotation === 90 || rotation === 270
      meta.width = swap ? vs.height : vs.width
      meta.height = swap ? vs.width : vs.height
    }
    const dur = Number(info.format?.duration)
    if (Number.isFinite(dur)) meta.durationMs = Math.round(dur * 1000)
    // Apple writes local time with offset; most others write UTC creation_time.
    const apple = tags['com.apple.quicktime.creationdate']
    const am = apple?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})([+-]\d{2}:?\d{2})?/)
    if (am) {
      meta.takenAt = `${am[1]} ${am[2]}`
      meta.tzOffsetMin = parseOffset(am[3])
    } else if (tags.creation_time) {
      const d = new Date(tags.creation_time)
      if (!isNaN(d.getTime()) && d.getUTCFullYear() > 1970) meta.takenAt = wallClock(d, fallbackOffsetMin)
    }
    const loc = parseIso6709(tags['com.apple.quicktime.location.iso6709'] ?? tags.location)
    if (loc) Object.assign(meta, loc)
    meta.cameraMake = tags['com.apple.quicktime.make'] ?? tags.make
    meta.cameraModel = tags['com.apple.quicktime.model'] ?? tags.model
    meta.contentId = tags['com.apple.quicktime.content.identifier']?.trim().toUpperCase() || undefined
    meta.exif = { codec: vs?.codec_name, fps: vs?.avg_frame_rate, bitRate: info.format?.bit_rate, format: info.format?.format_name }
    return meta
  } catch {
    return {}
  }
}
