import type { Ctx } from './context'
import { notFound } from './errors'
import { openStored, primed, type StoredFile } from './stored'

/** Headers for every photo/video response: never run as a page, never sniffed into something else. */
export const MEDIA_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
  'cross-origin-resource-policy': 'same-origin',
}

/** Serve a stored (encrypted) file with ETag + HTTP Range support (needed for video seeking). */
export async function serveFile(c: Ctx, path: string, mime: string, opts: { downloadName?: string; cache?: string } = {}) {
  let f: StoredFile
  try { f = await openStored(path) } catch (e: any) {
    if (e?.code === 'ENOENT') notFound('File')
    throw e
  }
  const size = f.size
  const etag = `"${f.id}-${size.toString(36)}"`
  const headers: Record<string, string> = {
    ...MEDIA_HEADERS,
    'accept-ranges': 'bytes',
    'content-type': mime,
    'cache-control': opts.cache ?? 'private, max-age=86400',
    etag,
  }
  if (opts.downloadName) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(opts.downloadName)}`
  if (c.req.header('if-none-match') === etag) { await f.close(); return new Response(null, { status: 304, headers }) }

  const range = c.req.header('range')?.match(/^bytes=(\d*)-(\d*)$/)
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2])
    let end = range[1] && range[2] ? Number(range[2]) : size - 1
    start = Math.max(0, start); end = Math.min(end, size - 1)
    if (start > end || start >= size) { await f.close(); return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } }) }
    if (c.req.method === 'HEAD') { await f.close(); return new Response(null, { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } }) }
    return new Response(await primed(f.stream(start, end)), {
      status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
    })
  }
  if (c.req.method === 'HEAD' || size === 0) { await f.close(); return new Response(null, { status: 200, headers: { ...headers, 'content-length': String(size) } }) }
  return new Response(await primed(f.stream()), { status: 200, headers: { ...headers, 'content-length': String(size) } })
}

export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file'
  const clean = base.replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^\.+/, '').trim()
  if (!clean) return 'file'
  if (clean.length <= 180) return clean
  const dot = clean.lastIndexOf('.')
  const ext = dot > 0 ? clean.slice(dot) : ''
  return clean.slice(0, 180 - ext.length) + ext
}
