const IMAGE: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp',
  dng: 'image/x-adobe-dng', cr2: 'image/x-canon-cr2', cr3: 'image/x-canon-cr3', nef: 'image/x-nikon-nef',
  arw: 'image/x-sony-arw', orf: 'image/x-olympus-orf', rw2: 'image/x-panasonic-rw2', raf: 'image/x-fuji-raf',
}
const VIDEO: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', '3gp': 'video/3gpp', mkv: 'video/x-matroska',
  webm: 'video/webm', avi: 'video/x-msvideo', mts: 'video/mp2t', m2ts: 'video/mp2t', wmv: 'video/x-ms-wmv',
}

export const BROWSER_PLAYABLE_VIDEO = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'])

export function detectMedia(filename: string, contentType?: string | null): { type: 'image' | 'video'; mime: string } | null {
  const ext = filename.toLowerCase().split('.').pop() ?? ''
  if (IMAGE[ext]) return { type: 'image', mime: IMAGE[ext] }
  if (VIDEO[ext]) return { type: 'video', mime: VIDEO[ext] }
  if (contentType?.startsWith('image/')) return { type: 'image', mime: contentType }
  if (contentType?.startsWith('video/')) return { type: 'video', mime: contentType }
  return null
}

export const supportedExtensions = [...Object.keys(IMAGE), ...Object.keys(VIDEO)]

const DEMUXER: Record<string, string> = {
  'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/3gpp': 'mov', 'video/x-m4v': 'mov',
  'video/webm': 'matroska', 'video/x-matroska': 'matroska', 'video/x-msvideo': 'avi', 'video/mp2t': 'mpegts', 'video/x-ms-wmv': 'asf',
}
/**
 * The ffmpeg demuxer for a stored video. Forcing it (-f) means ffmpeg never guesses the format from the
 * content, which is how booby-trapped "videos" (playlists that point at other files) get it to read things.
 */
export const demuxerFor = (mime: string): string | undefined => DEMUXER[mime]
