/// <reference types="google.maps" />
// Loads the Google Maps JavaScript API once per page, without an npm dependency.
// Google only allows one API key per page load, so a changed key needs a reload.

export type GoogleMapType = 'roadmap' | 'satellite' | 'hybrid' | 'terrain'
export type GoogleLibs = { maps: google.maps.MapsLibrary; core: google.maps.CoreLibrary }

const CALLBACK = '__photoxGoogleMapsReady'
let loading: Promise<GoogleLibs> | null = null
let loadedKey: string | null = null
let authFailed = false
const authListeners = new Map<() => void, string>()

export class KeyChangedError extends Error {
  constructor() { super('The Google Maps key changed after the map was loaded. Reload the page to use the new key.') }
}

/** Load the API with this key. Rejects with KeyChangedError if a different key is already loaded. */
export function loadGoogleMaps(apiKey: string): Promise<GoogleLibs> {
  if (loadedKey && loadedKey !== apiKey) return Promise.reject(new KeyChangedError())
  if (loading) return loading
  loadedKey = apiKey
  authFailed = false
  loading = new Promise<void>((resolve, reject) => {
    const w = window as any
    w[CALLBACK] = () => resolve()
    // Google calls this global when the key is invalid, the API isn't enabled, billing is off or the referrer isn't allowed.
    w.gm_authFailure = () => { authFailed = true; for (const [f, key] of authListeners) if (key === loadedKey) f() }
    const s = document.createElement('script')
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=${CALLBACK}`
    s.async = true
    s.onerror = () => {
      s.remove(); loading = null; loadedKey = null
      reject(new Error('Could not download Google Maps. Check the internet connection, or whether an ad or tracker blocker is blocking maps.googleapis.com.'))
    }
    document.head.appendChild(s)
  }).then(async () => {
    const [maps, core] = await Promise.all([google.maps.importLibrary('maps'), google.maps.importLibrary('core')])
    return { maps: maps as google.maps.MapsLibrary, core: core as google.maps.CoreLibrary }
  })
  return loading
}

/**
 * Calls fn if Google rejects this key (now, if it already has). A failure of some other,
 * earlier-loaded key is not reported; loadGoogleMaps rejects with KeyChangedError for that.
 * Returns an unsubscribe function.
 */
export function onGoogleAuthFailure(apiKey: string, fn: () => void): () => void {
  if (authFailed && apiKey === loadedKey) queueMicrotask(fn)
  authListeners.set(fn, apiKey)
  return () => { authListeners.delete(fn) }
}

export const googleKeyHelp = () =>
  `Google rejected the API key. Check that the Maps JavaScript API is enabled for the key's project, billing is set up, and the key's website restriction includes ${location.origin}/*`

export const isDark = () => document.documentElement.classList.contains('dark')
