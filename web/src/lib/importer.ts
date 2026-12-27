/**
 * Sending Google Takeout / iCloud archive parts to an import session.
 *
 * A part is a 50 GB zip, so it goes up with exactly the same resumable protocol as a long video
 * (lib/upload.tsx): pieces the size the server asks for, retry from the offset the server reports, and the
 * upload id kept in localStorage so closing the tab mid-part does not mean starting that part again.
 */
import type { QueryClient } from '@tanstack/react-query'
import { pct } from './format'
import { UploadError, xhr } from './upload'

export type ImportSource = 'google' | 'apple' | 'generic'

/**
 * The one percentage an import is ever shown as. The progress page follows the SSE stream and the header
 * pill polls the list, so they see the same numbers a moment apart; rounding them the same way here is what
 * keeps the pill from saying 50% beside a page that says 53%.
 */
export const importPct = (s: { bytesDone: number; bytesTotal: number }) => Math.round(pct(s.bytesDone, s.bytesTotal))

/**
 * A finished import adds photos, albums and places, so every cached view of the library is stale. Both the
 * progress page and the header pill call this, which is why the refresh happens on whatever page you are on.
 */
export function invalidateAfterImport(qc: QueryClient) {
  for (const key of [['timeline'], ['usage'], ['albums'], ['memories'], ['search'], ['map']]) qc.invalidateQueries({ queryKey: key })
}

export type PartState = {
  key: number
  name: string
  size: number
  loaded: number
  state: 'queued' | 'sending' | 'done' | 'error'
  error?: string
}

type UploadState = { id: string; offset: number; chunkSize: number; pieceBytes: number; complete: boolean }

const RESUME_KEY = (importId: string, f: File) => `photox-import:${importId}:${f.name}:${f.size}:${f.lastModified}`
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** An archive an import can open. Everything else is rejected before a byte is sent. */
export const ARCHIVE_EXT = /\.(zip|tar|tgz|tar\.gz)$/i
export const isArchive = (f: File) => ARCHIVE_EXT.test(f.name)

/** Upload one part and hand it to the import. Throws an UploadError the page can show. */
export async function sendArchive(importId: string, file: File, onProgress: (loaded: number) => void): Promise<void> {
  const key = RESUME_KEY(importId, file)
  let st: UploadState | null = null
  const saved = localStorage.getItem(key)
  if (saved) st = await xhr('GET', `/api/uploads/${saved}`, null, {}).catch(() => null)
  if (!st) {
    st = await xhr('POST', `/api/imports/${importId}/archives`, JSON.stringify({ filename: file.name, size: file.size }), { 'content-type': 'application/json' })
    // The import's own response names the upload as uploadId; from here on it is a plain upload.
    st = { ...(st as unknown as { uploadId: string; offset: number; chunkSize: number; pieceBytes: number }), id: (st as unknown as { uploadId: string }).uploadId, complete: false }
    localStorage.setItem(key, st.id)
  }
  const id = st.id
  let offset = st.offset
  const piece = Math.max(st.chunkSize, st.pieceBytes - (st.pieceBytes % st.chunkSize))
  let failures = 0
  onProgress(offset)
  while (offset < file.size) {
    const end = Math.min(file.size, offset + piece)
    try {
      const r: UploadState = await xhr('PUT', `/api/uploads/${id}?offset=${offset}`, file.slice(offset, end), { 'content-type': 'application/octet-stream' }, (l) => onProgress(offset + l))
      offset = r.offset
      failures = 0
    } catch (e) {
      const err = e as UploadError
      if (err.code === 'OFFSET_MISMATCH' && typeof (err.details as { offset?: number })?.offset === 'number') { offset = (err.details as { offset: number }).offset; continue }
      if (err.status === 410 || err.status === 404) { localStorage.removeItem(key); throw err }
      const retryable = err.status === 0 || err.status === 409 || err.status >= 500
      if (!retryable || ++failures > 8) throw err
      await wait(Math.min(30_000, 1000 * 2 ** failures))
      const now: UploadState | null = await xhr('GET', `/api/uploads/${id}`, null, {}).catch(() => null)
      if (now) offset = now.offset
    }
    onProgress(offset)
  }
  await xhr('POST', `/api/imports/${importId}/archives/${id}/finish`, null, {})
  localStorage.removeItem(key)
}
