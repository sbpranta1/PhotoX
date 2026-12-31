import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'

export type UploadItem = {
  key: number; name: string; size: number; loaded: number
  state: 'queued' | 'uploading' | 'done' | 'duplicate' | 'error'; error?: string; assetId?: string
}
type Ctx = { items: UploadItem[]; add: (files: File[], opts?: { albumId?: string }) => void; clear: () => void; active: boolean }
const UploadCtx = createContext<Ctx>(null!)
export const useUploads = () => useContext(UploadCtx)

const ACCEPT = /^(image|video)\//
const EXT = /\.(jpe?g|png|gif|webp|avif|heic|heif|tiff?|bmp|dng|cr2|cr3|nef|arw|orf|rw2|raf|srw|pef|mp4|mov|m4v|3gp|mkv|webm|avi|mts|m2ts)$/i
export const isMedia = (f: File) => ACCEPT.test(f.type) || EXT.test(f.name)
/** Files sent at the same time. Browsers allow 6 connections per server; the rest stay free for thumbnails. */
const CONCURRENCY = 4

type Result = { id: string; duplicate: boolean }
export class UploadError extends Error { constructor(public status: number, public code: string, message: string, public details?: any) { super(message) } }

/** One XHR with upload progress. Resolves with the parsed JSON body, rejects with an UploadError. */
export function xhr(method: string, url: string, body: XMLHttpRequestBodyInit | null, headers: Record<string, string>, onProgress?: (loaded: number) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open(method, url)
    x.withCredentials = true
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v)
    if (onProgress) x.upload.onprogress = (e) => onProgress(e.loaded)
    x.onload = () => {
      let b: any = null
      try { b = JSON.parse(x.responseText) } catch { /* not json */ }
      if (x.status >= 200 && x.status < 300) resolve(b)
      else reject(new UploadError(x.status, b?.error?.code ?? 'HTTP_' + x.status, friendly(x.status, b?.error?.code, b?.error?.message), b?.error?.details))
    }
    x.onerror = () => reject(new UploadError(0, 'NETWORK', 'Network error'))
    x.send(body)
  })
}

function friendly(status: number, code: string | undefined, msg: string | undefined): string {
  if (code === 'VAULT_SEALED') return 'The server is locked. Unlock it and try again.'
  if (status === 413 && !msg) return 'File is too large for the server or the tunnel'
  return msg ?? `Upload failed (${status})`
}

/** Small files: one request. A dropped connection or a busy server is retried a few times instead of failing the file. */
async function sendWhole(file: File, onProgress: (loaded: number) => void): Promise<Result> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await xhr('POST', '/api/assets', file, {
        'content-type': file.type || 'application/octet-stream',
        'x-filename': encodeURIComponent(file.name),
        'x-file-modified': String(file.lastModified),
        'x-timezone-offset': String(-new Date().getTimezoneOffset()),
      }, onProgress)
    } catch (e) {
      const err = e as UploadError
      const transient = err.status === 0 || err.status === 502 || err.status === 504 || (err.status === 503 && err.code !== 'VAULT_SEALED')
      if (!transient || attempt >= 3) throw err
      onProgress(0)
      await wait(2000 * 2 ** attempt)
    }
  }
}

/**
 * Big files (long videos, huge RAW photos): resumable upload in pieces. Each piece is a normal-sized
 * request (Cloudflare's free plan refuses request bodies over 100 MB), a dropped connection only
 * re-sends the current piece, and the upload id is remembered so a reload continues where it stopped.
 */
const RESUME_KEY = (f: File) => `photox-upload:${f.name}:${f.size}:${f.lastModified}`
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
type UploadState = { id: string; offset: number; chunkSize: number; pieceBytes: number; complete: boolean }

async function sendResumable(file: File, onProgress: (loaded: number) => void): Promise<Result> {
  const key = RESUME_KEY(file)
  let st: UploadState | null = null
  const saved = localStorage.getItem(key)
  if (saved) st = await xhr('GET', `/api/uploads/${saved}`, null, {}).catch(() => null)
  if (!st) {
    st = await xhr('POST', '/api/uploads', JSON.stringify({ filename: file.name, size: file.size, modifiedMs: file.lastModified, tzOffsetMin: -new Date().getTimezoneOffset() }), { 'content-type': 'application/json' })
    localStorage.setItem(key, st!.id)
  }
  const id = st!.id
  let offset = st!.offset
  const piece = Math.max(st!.chunkSize, st!.pieceBytes - (st!.pieceBytes % st!.chunkSize))
  let failures = 0
  onProgress(offset)
  while (offset < file.size) {
    const end = Math.min(file.size, offset + piece)
    try {
      const r: UploadState = await xhr('PUT', `/api/uploads/${id}?offset=${offset}`, file.slice(offset, end), { 'content-type': 'application/octet-stream' }, (l) => onProgress(offset + l))
      offset = r.offset; failures = 0
    } catch (e) {
      const err = e as UploadError
      if (err.code === 'OFFSET_MISMATCH' && typeof err.details?.offset === 'number') { offset = err.details.offset; continue }
      if (err.status === 410 || err.status === 404) { localStorage.removeItem(key); throw err }
      const retryable = err.status === 0 || err.status === 409 || err.status >= 500
      if (!retryable || ++failures > 8) throw err
      await wait(Math.min(30_000, 1000 * 2 ** failures))
      // Ask the server how much really arrived before sending again.
      const now: UploadState | null = await xhr('GET', `/api/uploads/${id}`, null, {}).catch(() => null)
      if (now) offset = now.offset
    }
    onProgress(offset)
  }
  // Finishing checks, scans and encrypts the whole file; a 503 (scanner busy/down) keeps the upload so we can retry.
  for (let attempt = 0; ; attempt++) {
    try {
      const r: Result = await xhr('POST', `/api/uploads/${id}/finish`, null, {})
      localStorage.removeItem(key)
      return r
    } catch (e) {
      const err = e as UploadError
      if ((err.status === 503 && err.code !== 'VAULT_SEALED') || err.status === 0) {
        if (attempt < 5) { await wait(5000 * (attempt + 1)); continue }
      }
      if (err.status !== 503 && err.status !== 0) localStorage.removeItem(key)
      throw err
    }
  }
}

/** Above this, use resumable pieces. Must stay well under Cloudflare's 100 MB request limit. */
const WHOLE_MAX = 64 * 1024 * 1024
const send = (file: File, onProgress: (loaded: number) => void) => (file.size > WHOLE_MAX ? sendResumable(file, onProgress) : sendWhole(file, onProgress))

let seq = 0
export function UploadProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [items, setItems] = useState<UploadItem[]>([])
  const queue = useRef<{ key: number; file: File; albumId?: string }[]>([])
  const running = useRef(0)
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const patch = (key: number, p: Partial<UploadItem>) => setItems((l) => l.map((i) => (i.key === key ? { ...i, ...p } : i)))
  const scheduleRefresh = useCallback(() => {
    clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => {
      qc.invalidateQueries({ queryKey: ['timeline'] }); qc.invalidateQueries({ queryKey: ['usage'] }); qc.invalidateQueries({ queryKey: ['albums'] })
    }, 800)
  }, [qc])

  const pump = useCallback(() => {
    while (running.current < CONCURRENCY && queue.current.length) {
      const job = queue.current.shift()!
      running.current++
      patch(job.key, { state: 'uploading' })
      // Progress events come many times a second per file; redrawing a list of thousands that often slows
      // the whole tab (and with it the upload), so the bar moves at most five times a second.
      let last = 0
      send(job.file, (loaded) => { const now = performance.now(); if (now - last > 200) { last = now; patch(job.key, { loaded }) } })
        .then(async (r) => {
          patch(job.key, { state: r.duplicate ? 'duplicate' : 'done', loaded: job.file.size, assetId: r.id })
          if (job.albumId) await api.POST('/api/albums/{id}/assets', { params: { path: { id: job.albumId } }, body: { ids: [r.id] } })
          scheduleRefresh()
        })
        .catch((e) => patch(job.key, { state: 'error', error: e.message }))
        .finally(() => { running.current--; pump() })
    }
  }, [scheduleRefresh])

  const add = useCallback((files: File[], opts?: { albumId?: string }) => {
    const fresh = files.filter(isMedia).map((f) => ({ key: ++seq, file: f, albumId: opts?.albumId }))
    if (!fresh.length) return
    setItems((l) => [...l.slice(-1000), ...fresh.map((j) => ({ key: j.key, name: j.file.name, size: j.file.size, loaded: 0, state: 'queued' as const }))])
    queue.current.push(...fresh)
    pump()
  }, [pump])

  const clear = useCallback(() => setItems((l) => l.filter((i) => i.state === 'queued' || i.state === 'uploading')), [])
  const active = items.some((i) => i.state === 'queued' || i.state === 'uploading')
  return <UploadCtx.Provider value={{ items, add, clear, active }}>{children}</UploadCtx.Provider>
}

/** Collect files from a drop, including whole folders (recursively). */
export async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[]
  if (!entries.length) return [...dt.files]
  const out: File[] = []
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) out.push(await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)))
    else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader()
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej))
        if (!batch.length) break
        for (const c of batch) await walk(c)
      }
    }
  }
  for (const e of entries) await walk(e)
  return out
}
