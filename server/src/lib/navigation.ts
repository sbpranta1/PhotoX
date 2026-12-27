/**
 * Telling a browser address-bar visit apart from an API call.
 *
 * The API is not a place to browse: typing /api/assets must not print JSON into a window the user
 * can read, screenshot or leave open. Fetch Metadata says it outright; the headers a browser sends
 * for a page load are the fallback for the ones that do not (older Safari).
 */
export type RequestHints = {
  secFetchDest?: string | null
  secFetchMode?: string | null
  accept?: string | null
  authorization?: string | null
}

/** True when this request is a top-level page load (address bar, link, bookmark). */
export function isBrowserNavigation(h: RequestHints): boolean {
  const dest = h.secFetchDest?.trim().toLowerCase()
  const mode = h.secFetchMode?.trim().toLowerCase()
  // Fetch Metadata is authoritative where it exists: the app's own fetch() is dest=empty, an <img>
  // is dest=image, and only a page load is dest=document / mode=navigate.
  if (dest || mode) return dest === 'document' || (!dest && mode === 'navigate')
  // Without it: a page load asks for HTML and carries no bearer token (the app and the mobile
  // client always ask for JSON, curl sends */*).
  if (h.authorization) return false
  return (h.accept ?? '').toLowerCase().includes('text/html')
}

/** The headers of a Hono/Fetch request, in the shape [isBrowserNavigation] reads. */
export const hintsOf = (req: { header(name: string): string | undefined }): RequestHints => ({
  secFetchDest: req.header('sec-fetch-dest') ?? null,
  secFetchMode: req.header('sec-fetch-mode') ?? null,
  accept: req.header('accept') ?? null,
  authorization: req.header('authorization') ?? null,
})

const NOT_FOUND_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Not found</title>
<meta http-equiv="refresh" content="0;url=/">
</head>
<body>
<p>Not found. <a href="/">Go to PhotoX</a>.</p>
</body>
</html>
`

/**
 * What a browser gets for an /api URL it navigated to: a 404 that bounces back to the app. The
 * redirect is a meta refresh, not a script, because the page CSP allows no inline script.
 */
export const apiNavigationResponse = (): Response => new Response(NOT_FOUND_PAGE, {
  status: 404,
  headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
})

/** Only JSON is replaced: media, downloads and OAuth redirects must keep working in a browser. */
export const isJsonResponse = (res: Response): boolean => (res.headers.get('content-type') ?? '').toLowerCase().includes('json')
