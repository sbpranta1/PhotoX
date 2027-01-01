import { createHash } from 'node:crypto'
import { extname, join, normalize } from 'node:path'
import { Scalar } from '@scalar/hono-api-reference'
import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import { config } from './config'
import { authenticate, requireAdmin, requireUser } from './lib/auth'
import { isHttps, type AppEnv } from './lib/context'
import { ApiError } from './lib/errors'
import { IntegrityError } from './lib/integrity'
import { CryptFileError } from './lib/cryptfile'
import { apiNavigationResponse, hintsOf, isBrowserNavigation, isJsonResponse } from './lib/navigation'
import { getSettings } from './lib/settings'
import * as vault from './lib/vault'
import { router } from './lib/router'
import { adminBackupRoutes } from './routes/admin/backup'
import { adminMediaRoutes } from './routes/admin/media'
import { adminStorageRoutes } from './routes/admin/storage'
import { adminSystemRoutes } from './routes/admin/system'
import { adminUserRoutes } from './routes/admin/users'
import { legalPage, legalRoutes } from './routes/legal'
import { createRoutes } from './routes/create'
import { albumRoutes } from './routes/albums'
import { assetRoutes } from './routes/assets'
import { authRoutes } from './routes/auth'
import { meRoutes } from './routes/me'
import { passkeyRoutes } from './routes/passkeys'
import { peopleRoutes } from './routes/people'
import { searchRoutes } from './routes/search'
import { sharedRoutes } from './routes/shared'
import { timelineRoutes } from './routes/timeline'
import { duoRoutes } from './routes/duo'
import { lockedRoutes } from './routes/locked'
import { importRoutes } from './routes/imports'
import { uploadRoutes } from './routes/uploads'
import { vaultRoutes } from './routes/vault'

/** Header of the generated spec; the build script writes the document without going through HTTP. */
export const openApiInfo = {
  openapi: '3.1.0',
  info: { title: 'PhotoX API', version: config.version, description: 'Self-hosted photo library. Every feature of the web app is available here.' },
  servers: [{ url: '/' }],
}

/** The only API calls answered while the vault is sealed: enough to show the unlock page. */
const SEALED_OK = [/^\/api\/vault\/(status|setup|unlock)$/, /^\/api\/server\/(ping|info)$/, /^\/api\/legal$/]

export function createApp() {
  const app = router()

  app.use('*', async (c, next) => {
    await next()
    c.header('x-content-type-options', 'nosniff')
    // Other sites only ever see the origin (never paths like /s/<token>). OpenStreetMap's tile
    // servers reject requests with no Referer at all, which is what 'same-origin' caused.
    c.header('referrer-policy', 'strict-origin-when-cross-origin')
    c.header('x-frame-options', 'DENY')
    c.header('cross-origin-opener-policy', 'same-origin')
    c.header('permissions-policy', 'camera=(), microphone=(), geolocation=(self), payment=(), usb=(), interest-cohort=()')
    if (isHttps(c)) c.header('strict-transport-security', 'max-age=31536000')
    if (new URL(c.req.url).pathname.startsWith('/api/') && !c.res.headers.has('cache-control')) c.header('cache-control', 'no-store')
  })
  // A browser that navigates to an /api URL gets a 404 page that bounces back to the app, never raw
  // JSON in a window: media, downloads and the OAuth redirects are not JSON, so they still work.
  const noBrowsing = createMiddleware<AppEnv>(async (c, next) => {
    await next()
    if (isJsonResponse(c.res) && isBrowserNavigation(hintsOf(c.req))) c.res = apiNavigationResponse()
  })
  app.use('/api', noBrowsing)
  app.use('/api/*', noBrowsing)
  // Sealed: everything except the unlock page's few calls gets 503 until the passphrase is typed.
  app.use('/api/*', async (c, next) => {
    if (vault.isUnlocked()) return next()
    const path = new URL(c.req.url).pathname
    if (!SEALED_OK.some((r) => r.test(path))) {
      return c.json({ error: { code: 'VAULT_SEALED', message: 'The server is locked. Unlock it with the passphrase first.', details: { state: vault.state() } } }, 503)
    }
    return next()
  })
  app.use('/api/*', authenticate)

  const api = router()
  api.route('/', authRoutes)
  api.route('/', meRoutes)
  api.route('/', passkeyRoutes)
  api.route('/', assetRoutes)
  api.route('/', timelineRoutes)
  api.route('/', albumRoutes)
  api.route('/', peopleRoutes)
  api.route('/', searchRoutes)
  api.route('/', sharedRoutes)
  api.route('/', duoRoutes)
  api.route('/', lockedRoutes)
  api.route('/', uploadRoutes)
  api.route('/', importRoutes)
  api.route('/', vaultRoutes)
  api.route('/', legalRoutes)
  api.route('/', createRoutes)

  const admin = router()
  admin.use('/admin/*', requireUser, requireAdmin)
  admin.route('/', adminUserRoutes)
  admin.route('/', adminSystemRoutes)
  admin.route('/', adminStorageRoutes)
  admin.route('/', adminBackupRoutes)
  admin.route('/', adminMediaRoutes)
  api.route('/', admin)

  app.route('/api', api)

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearer', { type: 'http', scheme: 'bearer', description: 'Session token from /auth/login (apps) or an API key (pxk_...)' })
  app.openAPIRegistry.registerComponent('securitySchemes', 'cookie', { type: 'apiKey', in: 'cookie', name: 'photox_session' })
  app.openAPIRegistry.registerComponent('securitySchemes', 'apiKey', { type: 'apiKey', in: 'header', name: 'x-api-key' })
  // The reference lists every endpoint and the version of this build: that is for an admin, not for
  // whoever finds the address. Everyone else is told the same thing as for any unknown path.
  const adminOnly = createMiddleware<AppEnv>(async (c, next) => {
    if (c.get('user')?.role !== 'admin') return c.json({ error: { code: 'NOT_FOUND', message: 'No such endpoint' } }, 404)
    return next()
  })
  app.use('/api/openapi.json', adminOnly)
  app.use('/api/docs', adminOnly)
  app.doc31('/api/openapi.json', openApiInfo)
  app.get('/api/docs', Scalar({ url: '/api/openapi.json', pageTitle: 'PhotoX API' }))

  app.onError((err, c) => {
    if (err instanceof vault.VaultSealedError) return c.json({ error: { code: 'VAULT_SEALED', message: 'The server is locked. Unlock it with the passphrase first.' } }, 503)
    if (err instanceof CryptFileError) {
      console.error('[storage]', err.message)
      return c.json({ error: { code: 'DAMAGED_FILE', message: 'This file is damaged or was changed on disk, so it is not served' } }, 500)
    }
    if (err instanceof IntegrityError) return c.json({ error: { code: 'INTEGRITY', message: err.message } }, 409)
    if (err instanceof ApiError) return c.json({ error: { code: err.code, message: err.message, details: err.extra } }, err.status)
    if (err instanceof HTTPException) return c.json({ error: { code: 'HTTP_' + err.status, message: err.message } }, err.status)
    console.error('[api] unhandled error', err)
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong on the server' } }, 500)
  })

  // Privacy Policy and Terms: public pages for people, app-store reviewers and crawlers.
  app.get('/privacy', () => legalPage('privacy'))
  app.get('/terms', () => legalPage('terms'))

  app.notFound(async (c) => {
    const path = new URL(c.req.url).pathname
    if (path === '/api' || path.startsWith('/api/')) return c.json({ error: { code: 'NOT_FOUND', message: 'No such endpoint' } }, 404)
    return serveWeb(path)
  })

  return app
}

/** Serve the built web app (single-page app: unknown paths fall back to index.html). */
async function serveWeb(path: string): Promise<Response> {
  const root = config.webDist
  const safe = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, '')
  if (safe.startsWith('..')) return new Response('Not found', { status: 404 })
  const file = Bun.file(join(root, safe))
  if (safe && extname(safe) && (await file.exists())) {
    const immutable = safe.startsWith('assets/') || safe.startsWith('assets\\')
    return new Response(file, { headers: { 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' } })
  }
  const index = Bun.file(join(root, 'index.html'))
  if (await index.exists()) {
    const html = await index.text()
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': await pageCsp(html) } })
  }
  return new Response('PhotoX API is running. Web app not built yet (run the web build).', { status: 200 })
}

/**
 * Content-Security-Policy for the web app: scripts only from this server (plus the one inline theme script,
 * allowed by its hash), so an injected <script> or a file pretending to be a page can't run. Google's
 * domains are only allowed when the Google Maps provider is switched on.
 */
async function pageCsp(html: string): Promise<string> {
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`)
  let google = false
  if (vault.isUnlocked()) {
    try { google = (await getSettings()).map.provider === 'google' } catch {}
  }
  const g = google ? ' https://*.googleapis.com https://*.gstatic.com https://*.google.com' : ''
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}${g}`,
    `style-src 'self' 'unsafe-inline'${google ? ' https://fonts.googleapis.com' : ''}`,
    // Map tiles come from whichever tile server the admin configured.
    "img-src 'self' data: blob: https:",
    `font-src 'self' data:${google ? ' https://fonts.gstatic.com' : ''}`,
    `connect-src 'self'${g}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}
