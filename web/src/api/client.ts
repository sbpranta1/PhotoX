import createClient from 'openapi-fetch'
import type { components, paths } from './schema'

export type S = components['schemas']
export type User = S['User']
export type Asset = S['Asset']
export type AssetDetail = S['AssetDetail']
export type TimelineAsset = S['TimelineAsset']
export type Album = S['Album']
export type Settings = S['Settings']
export type SharedLink = S['SharedLink']
export type TranscodeHardware = S['TranscodeHardware']
export type Edits = S['Edits']
export type DuoStatus = S['DuoStatus']
export type LockedStatus = S['LockedStatus']
export type VaultKey = S['VaultKey']
export type SecurityStatus = S['SecurityStatus']

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message) }
}

export const api = createClient<paths>({ baseUrl: '', credentials: 'include' })

// Session expiry anywhere in the app sends the user back to the sign-in page.
let onUnauthorized: (() => void) | null = null
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn }
// The server was locked (restart or "Lock now"): the app swaps to the unlock page.
let onSealed: (() => void) | null = null
export const setSealedHandler = (fn: () => void) => { onSealed = fn }

/** Unwrap an openapi-fetch result: return data, or throw an ApiError with the server's message. */
export async function ok<T>(p: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await p
  if (response.ok) return data as T
  const e = (error as { error?: { code?: string; message?: string; details?: unknown } } | undefined)?.error
  if (response.status === 503 && e?.code === 'VAULT_SEALED') onSealed?.()
  if (response.status === 401 && e?.code !== 'INVALID_CREDENTIALS' && e?.code !== 'INVALID_CODE') onUnauthorized?.()
  throw new ApiError(response.status, e?.code ?? 'HTTP_' + response.status, e?.message ?? response.statusText ?? 'Request failed', e?.details)
}

export const thumbUrl = (id: string, size: 'thumb' | 'preview' = 'thumb', v?: string) =>
  `/api/assets/${id}/thumbnail?size=${size}${v ? `&v=${encodeURIComponent(v)}` : ''}`
/** Cache key for thumbnails: changes when processing finishes or the photo is edited. */
export const thumbVer = (a: { status: string; editedAt?: string | null }) => a.status + (a.editedAt ? `-${a.editedAt}` : '')
/** Full-size JPEG with the edits applied (only for edited photos). */
export const editedUrl = (id: string) => `/api/assets/${id}/edited`
export const originalUrl = (id: string, download = false) => `/api/assets/${id}/original${download ? '?download=1' : ''}`
/** The video file as stored (Live Photo motion halves play this directly). Full videos go through VideoPlayer. */
export const videoUrl = (id: string) => `/api/assets/${id}/video`
/** Base URL of an asset, for VideoPlayer (which adds /playback, /video and /stream/...). */
export const assetUrl = (id: string) => `/api/assets/${id}`

/** Public share-link URLs (no sign-in; the unlock cookie covers password-protected links). */
export const sharedUrl = {
  thumb: (token: string, id: string, size: 'thumb' | 'preview' = 'thumb') => `/api/shared/${token}/assets/${id}/thumbnail?size=${size}`,
  video: (token: string, id: string) => `/api/shared/${token}/assets/${id}/video`,
  asset: (token: string, id: string) => `/api/shared/${token}/assets/${id}`,
  original: (token: string, id: string, download = false) => `/api/shared/${token}/assets/${id}/original${download ? '?download=1' : ''}`,
  download: (token: string) => `/api/shared/${token}/download`,
}
/** Full link a recipient opens, e.g. https://photos.example.com/s/abc123 */
export const shareLinkUrl = (path: string, externalUrl?: string | null) => (externalUrl || window.location.origin).replace(/\/$/, '') + path

/** Download many originals as a zip via a form POST so the browser streams it straight to disk. */
export function downloadZip(ids: string[]) {
  const f = document.createElement('form')
  f.method = 'POST'; f.action = '/api/assets/download'; f.style.display = 'none'
  const i = document.createElement('input'); i.name = 'ids'; i.value = ids.join(','); f.appendChild(i)
  document.body.appendChild(f); f.submit(); f.remove()
}
