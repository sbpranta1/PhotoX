/**
 * ffmpeg and ffprobe can't read our encrypted files, and writing a decrypted copy of a 5 GB video to disk
 * would defeat the point. Instead they read it over HTTP from this tiny server, which listens on
 * 127.0.0.1 only and decrypts on the fly. Every file gets its own unguessable, short-lived URL, and
 * seeking (Range requests) only decrypts the pieces asked for.
 */
import { randomBytes } from 'node:crypto'
import type { Server } from 'bun'
import { openStored, primed } from './stored'

type Grant = { path: string; expires: number }
const grants = new Map<string, Grant>()
let server: Server<undefined> | null = null

function ensureServer(): Server<undefined> {
  if (server) return server
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 255,
    async fetch(req) {
      const token = new URL(req.url).pathname.slice(1)
      const g = grants.get(token)
      if (!g || g.expires < Date.now()) return new Response('not found', { status: 404 })
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405 })
      let f
      try { f = await openStored(g.path) } catch { return new Response('unreadable', { status: 500 }) }
      const size = f.size
      const base = { 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' }
      const m = req.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/)
      if (m && (m[1] || m[2])) {
        let start = m[1] ? Number(m[1]) : size - Number(m[2])
        let end = m[1] && m[2] ? Number(m[2]) : size - 1
        start = Math.max(0, start); end = Math.min(end, size - 1)
        if (start > end || start >= size) { await f.close(); return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } }) }
        const headers = { ...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) }
        if (req.method === 'HEAD') { await f.close(); return new Response(null, { status: 206, headers }) }
        try { return new Response(await primed(f.stream(start, end)), { status: 206, headers }) } catch { return new Response('unreadable', { status: 500 }) }
      }
      const headers = { ...base, 'content-length': String(size) }
      if (req.method === 'HEAD' || size === 0) { await f.close(); return new Response(null, { status: 200, headers }) }
      try { return new Response(await primed(f.stream()), { status: 200, headers }) } catch { return new Response('unreadable', { status: 500 }) }
    },
  })
  return server
}

/** A loopback URL that serves the decrypted contents of `path`. Call release() when the tool is done. */
export function plainUrl(path: string, ttlMs = 8 * 3600_000): { url: string; release: () => void } {
  const srv = ensureServer()
  for (const [k, g] of grants) if (g.expires < Date.now()) grants.delete(k)
  const token = randomBytes(24).toString('base64url')
  grants.set(token, { path, expires: Date.now() + ttlMs })
  return { url: `http://127.0.0.1:${srv.port}/${token}`, release: () => { grants.delete(token) } }
}

/** Run `fn` with a loopback URL for an encrypted file. */
export async function withPlainUrl<T>(path: string, fn: (url: string) => Promise<T>, ttlMs?: number): Promise<T> {
  const g = plainUrl(path, ttlMs)
  try { return await fn(g.url) } finally { g.release() }
}

/** Forget every URL (vault locked). */
export function revokeAll() {
  grants.clear()
}

/** ffmpeg input options for reading one of our URLs: only plain HTTP over loopback, nothing else. */
export const FFMPEG_HTTP_INPUT = ['-protocol_whitelist', 'http,tcp', '-seekable', '1']
