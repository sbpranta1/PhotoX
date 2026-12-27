/**
 * Decide what a file really is from its first bytes, ignoring its name. Uploads are only accepted when the
 * content is one of the photo or video formats below; anything else (HTML, SVG, scripts, programs,
 * archives, PDFs, ...) is refused even if it is named .jpg.
 */
export type Sniffed = { type: 'image' | 'video'; mime: string; demuxer?: string; label: string }

const IMAGE_BY_EXT: Record<string, string> = {
  dng: 'image/x-adobe-dng', cr2: 'image/x-canon-cr2', nef: 'image/x-nikon-nef', arw: 'image/x-sony-arw',
  orf: 'image/x-olympus-orf', rw2: 'image/x-panasonic-rw2', tif: 'image/tiff', tiff: 'image/tiff',
}

const ascii = (b: Uint8Array, start: number, len: number) => String.fromCharCode(...b.subarray(start, start + len))
const at = (b: Uint8Array, off: number, ...bytes: number[]) => bytes.every((v, i) => b[off + i] === v)

/** ISO base media (MP4/MOV/HEIC/AVIF/CR3/3GP): look at the ftyp major and compatible brands. */
function sniffIsoBmff(b: Uint8Array): Sniffed | null {
  if (b.length < 12) return null
  const box = ascii(b, 4, 4)
  if (box === 'ftyp') {
    const size = Math.min(((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0, b.length)
    const brands = [ascii(b, 8, 4)]
    for (let o = 16; o + 4 <= size; o += 4) brands.push(ascii(b, o, 4))
    const has = (...x: string[]) => brands.some((br) => x.includes(br))
    const major = brands[0]!
    if (major === 'crx ') return { type: 'image', mime: 'image/x-canon-cr3', label: 'Canon CR3' }
    if (['avif', 'avis'].includes(major)) return { type: 'image', mime: 'image/avif', label: 'AVIF' }
    if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'].includes(major)) return { type: 'image', mime: 'image/heic', label: 'HEIC' }
    if (['mif1', 'msf1'].includes(major)) {
      if (has('avif', 'avis')) return { type: 'image', mime: 'image/avif', label: 'AVIF' }
      return { type: 'image', mime: has('heic', 'heix') ? 'image/heic' : 'image/heif', label: 'HEIF' }
    }
    if (major === 'qt  ') return { type: 'video', mime: 'video/quicktime', demuxer: 'mov', label: 'QuickTime' }
    if (major.startsWith('3g')) return { type: 'video', mime: 'video/3gpp', demuxer: 'mov', label: '3GP' }
    if (major === 'M4V ' || major === 'M4VP' || major === 'M4VH') return { type: 'video', mime: 'video/x-m4v', demuxer: 'mov', label: 'M4V' }
    if (['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'MSNV', 'XAVC', 'mmp4', 'NDAS', 'f4v ', 'kddi', 'CAEP'].includes(major) || has('isom', 'mp41', 'mp42'))
      return { type: 'video', mime: 'video/mp4', demuxer: 'mov', label: 'MP4' }
    return null
  }
  // Old QuickTime files without ftyp start straight with moov/mdat/wide/free.
  if (['moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(box)) return { type: 'video', mime: 'video/quicktime', demuxer: 'mov', label: 'QuickTime' }
  return null
}

export function sniff(head: Uint8Array, filename = ''): Sniffed | null {
  const b = head
  const ext = filename.toLowerCase().split('.').pop() ?? ''
  if (b.length < 4) return null
  if (at(b, 0, 0xff, 0xd8, 0xff)) return { type: 'image', mime: 'image/jpeg', label: 'JPEG' }
  if (at(b, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { type: 'image', mime: 'image/png', label: 'PNG' }
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return { type: 'image', mime: 'image/gif', label: 'GIF' }
  if (ascii(b, 0, 4) === 'RIFF' && b.length >= 12) {
    const kind = ascii(b, 8, 4)
    if (kind === 'WEBP') return { type: 'image', mime: 'image/webp', label: 'WebP' }
    if (kind === 'AVI ') return { type: 'video', mime: 'video/x-msvideo', demuxer: 'avi', label: 'AVI' }
    return null
  }
  if (ascii(b, 0, 2) === 'BM' && b.length >= 26) {
    const dib = (b[14]! | (b[15]! << 8) | (b[16]! << 16) | (b[17]! << 24)) >>> 0
    if ([12, 40, 52, 56, 64, 108, 124].includes(dib)) return { type: 'image', mime: 'image/bmp', label: 'BMP' }
    return null
  }
  if (ascii(b, 0, 15) === 'FUJIFILMCCD-RAW') return { type: 'image', mime: 'image/x-fuji-raf', label: 'Fujifilm RAF' }
  // TIFF family (and most camera RAW files, which are TIFF inside).
  if (at(b, 0, 0x49, 0x49, 0x2a, 0x00) || at(b, 0, 0x4d, 0x4d, 0x00, 0x2a)) {
    if (at(b, 8, 0x43, 0x52)) return { type: 'image', mime: 'image/x-canon-cr2', label: 'Canon CR2' }
    const mime = IMAGE_BY_EXT[ext] ?? 'image/tiff'
    return { type: 'image', mime, label: mime === 'image/tiff' ? 'TIFF' : ext.toUpperCase() }
  }
  if (at(b, 0, 0x49, 0x49, 0x52, 0x4f) || at(b, 0, 0x49, 0x49, 0x52, 0x53) || at(b, 0, 0x4d, 0x4d, 0x4f, 0x52)) return { type: 'image', mime: 'image/x-olympus-orf', label: 'Olympus ORF' }
  if (at(b, 0, 0x49, 0x49, 0x55, 0x00)) return { type: 'image', mime: 'image/x-panasonic-rw2', label: 'Panasonic RW2' }
  const iso = sniffIsoBmff(b)
  if (iso) return iso
  // Matroska / WebM (EBML header; DocType tells which).
  if (at(b, 0, 0x1a, 0x45, 0xdf, 0xa3)) {
    const text = ascii(b, 0, Math.min(b.length, 64))
    if (text.includes('webm')) return { type: 'video', mime: 'video/webm', demuxer: 'matroska', label: 'WebM' }
    return { type: 'video', mime: 'video/x-matroska', demuxer: 'matroska', label: 'Matroska' }
  }
  // MPEG transport stream: sync byte every 188 bytes (.ts/.mts), or every 192 with a 4-byte prefix (.m2ts).
  const sync = (start: number, step: number) => b.length >= start + step * 3 && [0, 1, 2].every((k) => b[start + k * step] === 0x47)
  if (sync(0, 188) || sync(4, 192)) return { type: 'video', mime: 'video/mp2t', demuxer: 'mpegts', label: 'MPEG-TS' }
  // ASF (WMV)
  if (at(b, 0, 0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)) return { type: 'video', mime: 'video/x-ms-wmv', demuxer: 'asf', label: 'WMV' }
  return null
}

/** Bytes needed for a reliable answer. */
export const SNIFF_BYTES = 4096
