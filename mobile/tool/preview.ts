// Serves the Flutter web build and proxies /api to a PhotoX server, so the
// app runs same-origin (no CORS) for quick visual checks on a laptop.
//   bun mobile/tool/preview.ts [--port 8088] [--api http://127.0.0.1:3000]
import { join, normalize } from 'node:path'

const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const port = Number(arg('--port', '8088'))
const api = arg('--api', 'http://127.0.0.1:3000').replace(/\/+$/, '')
const root = join(import.meta.dir, '..', 'build', 'web')

Bun.serve({
  port,
  async fetch(req) {
    const u = new URL(req.url)
    if (u.pathname.startsWith('/api/')) {
      const h = new Headers(req.headers); h.delete('host')
      const r = await fetch(api + u.pathname + u.search, { method: req.method, headers: h, body: req.body, redirect: 'manual' })
      // fetch already decompressed the body (e.g. Brotli from Cloudflare): drop the stale encoding headers,
      // or the browser tries to decode plain bytes again and the request fails.
      const out = new Headers(r.headers); out.delete('content-encoding'); out.delete('content-length')
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers: out })
    }
    const p = normalize(join(root, decodeURIComponent(u.pathname)))
    if (!p.startsWith(root)) return new Response('no', { status: 403 })
    const f = Bun.file(u.pathname === '/' ? join(root, 'index.html') : p)
    return (await f.exists()) ? new Response(f) : new Response(Bun.file(join(root, 'index.html')))
  },
})
console.log(`preview on http://127.0.0.1:${port} -> ${api}`)
