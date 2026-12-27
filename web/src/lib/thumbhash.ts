import { thumbHashToDataURL } from 'thumbhash'

const cache = new Map<string, string>()
/** Decode a base64 thumbhash into a tiny blurred data URL used as the placeholder while a thumbnail loads. */
export function placeholder(hash: string | null | undefined): string | undefined {
  if (!hash) return undefined
  let url = cache.get(hash)
  if (!url) {
    try {
      const bin = Uint8Array.from(atob(hash), (c) => c.charCodeAt(0))
      url = thumbHashToDataURL(bin)
    } catch { return undefined }
    if (cache.size > 5000) cache.clear()
    cache.set(hash, url)
  }
  return url
}
