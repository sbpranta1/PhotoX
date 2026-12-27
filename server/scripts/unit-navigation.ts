// Unit tests for the browser-navigation detector. Run: bun scripts/unit-navigation.ts
import { apiNavigationResponse, hintsOf, isBrowserNavigation, isJsonResponse } from '../src/lib/navigation'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}

// --- Fetch Metadata (every current browser)

t('address bar / link click is a navigation', isBrowserNavigation({ secFetchDest: 'document', secFetchMode: 'navigate', accept: 'text/html,*/*' }))
t('case and padding do not matter', isBrowserNavigation({ secFetchDest: ' Document ', secFetchMode: 'Navigate' }))
t("the app's own fetch is not", !isBrowserNavigation({ secFetchDest: 'empty', secFetchMode: 'cors', accept: 'application/json' }))
t('an <img> thumbnail is not', !isBrowserNavigation({ secFetchDest: 'image', secFetchMode: 'no-cors', accept: 'image/*,*/*' }))
t('a <video> source is not', !isBrowserNavigation({ secFetchDest: 'video', secFetchMode: 'no-cors' }))
t('an iframe is not treated as a top-level visit', !isBrowserNavigation({ secFetchDest: 'iframe', secFetchMode: 'navigate' }))
t('mode alone is enough when dest is missing', isBrowserNavigation({ secFetchMode: 'navigate' }))

// --- Older browsers with no Fetch Metadata at all

t('a page load asking for HTML counts', isBrowserNavigation({ accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }))
t('a bearer token is never a page load', !isBrowserNavigation({ accept: 'text/html', authorization: 'Bearer pxk_test' }))
t('the mobile client is not', !isBrowserNavigation({ accept: 'application/json' }))
t('curl is not', !isBrowserNavigation({ accept: '*/*' }))
t('no headers at all is not', !isBrowserNavigation({}))

// --- Reading them off a request

const req = (h: Record<string, string>) => ({ header: (n: string) => h[n.toLowerCase()] })
t('hints come from the request headers', isBrowserNavigation(hintsOf(req({ 'sec-fetch-dest': 'document' }))))
t('a missing header reads as null', hintsOf(req({})).accept === null)

// --- What a browser gets back

const page = apiNavigationResponse()
t('the reply is a 404', page.status === 404, page.status)
t('it is an HTML page', (page.headers.get('content-type') ?? '').includes('text/html'), page.headers.get('content-type'))
t('it is never cached', page.headers.get('cache-control') === 'no-store', page.headers.get('cache-control'))
const body = await page.text()
t('it bounces to the app without a script', body.includes('<meta http-equiv="refresh" content="0;url=/">') && !body.includes('<script'), body)

// --- Only JSON is replaced

t('a JSON body is replaced', isJsonResponse(new Response('{}', { headers: { 'content-type': 'application/json' } })))
t('a problem+json body too', isJsonResponse(new Response('{}', { headers: { 'content-type': 'application/problem+json' } })))
t('a download is left alone', !isJsonResponse(new Response('a,b', { headers: { 'content-type': 'text/csv' } })))
t('an image is left alone', !isJsonResponse(new Response('', { headers: { 'content-type': 'image/jpeg' } })))
t('an OAuth redirect is left alone', !isJsonResponse(new Response(null, { status: 302, headers: { location: '/login' } })))

console.log(`\n${pass} passed, ${failN} failed`)
if (failN) process.exit(1)
