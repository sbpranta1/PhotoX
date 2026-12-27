/**
 * Reading the archives an import is fed: Takeout/iCloud .zip parts, .tar.gz exports, and loose files in a
 * folder the admin put on the server. Everything an archive says about itself is treated as hostile input:
 *
 *  - entry names are normalised and anything that escapes the archive root (absolute, drive-letter, "..",
 *    backslash separators) is refused, so a name never reaches the file system at all (files are written
 *    to random staging paths and the name only ever becomes an `originalFilename` string),
 *  - an entry that writes more than it declared is cut off (zip bomb), as is an archive whose entries add
 *    up to far more than the archive itself,
 *  - entry count, entry size and sidecar size are capped, symlinks and nested archives are ignored.
 */
import { createGunzip } from 'node:zlib'
import { Readable } from 'node:stream'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import * as tar from 'tar-stream'
import yauzl from 'yauzl'
import { openStored, type StoredFile } from './stored'

/**
 * Where an archive's bytes are. Uploaded parts are encrypted in the library's staging area; files the
 * admin dropped in the server import folder are ordinary files and are only ever read, never written.
 */
export type ArchiveSource = { path: string; plain?: boolean }

async function openSource(src: ArchiveSource): Promise<StoredFile> {
  if (!src.plain) return openStored(src.path)
  const f = Bun.file(src.path)
  const size = f.size
  return {
    size, encrypted: false, id: `i${size.toString(36)}`,
    stream: (start = 0, end = size - 1) => f.slice(start, end + 1).stream(),
    read: async (start, end) => Buffer.from(await f.slice(start, end).arrayBuffer()),
    close: async () => {},
  }
}

export class ArchiveError extends Error {}

/** No real photo library has more entries than this, and an archive claiming to is not worth opening. */
export const MAX_ENTRIES = 500_000
/** Largest single file taken out of an archive (matches the resumable upload ceiling). */
export const MAX_ENTRY_BYTES = 20 * 1024 ** 3
/** Sidecars are small JSON/CSV; anything bigger is not metadata. */
export const MAX_SIDECAR_BYTES = 1024 * 1024
/** Media barely compresses, so an archive expanding beyond this many times its own size is a bomb. */
export const MAX_EXPANSION_RATIO = 50

/** How much of a seek range is decrypted at a time while reading a zip. */
const RANGE_STEP = 4 * 1024 * 1024

const SKIP_NAME = /(^|\/)(__MACOSX\/|\._|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i
const NESTED_ARCHIVE = /\.(zip|tar|tgz|gz|bz2|xz|7z|rar)$/i

export type ArchiveKind = 'zip' | 'tar' | 'file'

/** What kind of thing a name is, by extension. `null` = not something an import can open. */
export function archiveKind(name: string): ArchiveKind | null {
  const n = name.toLowerCase()
  if (n.endsWith('.zip')) return 'zip'
  if (n.endsWith('.tar.gz') || n.endsWith('.tgz') || n.endsWith('.tar')) return 'tar'
  return 'file'
}

/**
 * Make an entry name safe to keep and to compare: forward slashes, no leading separators, no drive letter,
 * no "." or ".." segments. Returns null when the name tried to escape (the entry is then skipped).
 */
export function normaliseEntryPath(raw: string): string | null {
  const s = raw.replace(/\\/g, '/').replace(/\0/g, '')
  if (/^[a-zA-Z]:/.test(s) || s.startsWith('//')) return null
  const parts = s.split('/').filter((p) => p !== '' && p !== '.')
  if (!parts.length) return null
  if (parts.some((p) => p === '..')) return null
  return parts.join('/')
}

export type ArchiveEntry = {
  /** Normalised path inside the archive. */
  path: string
  /** Last path segment. */
  name: string
  /** Declared uncompressed size. */
  size: number
  mtimeMs: number | null
  /** Plain bytes of this entry. Must be consumed (or skipped) before the walk moves on. */
  open(): Promise<AsyncIterable<Uint8Array>>
}

/** `false` from the visitor stops the walk (cancelled import). */
export type Visitor = (e: ArchiveEntry) => Promise<boolean | void>

type WalkState = { entries: number; bytes: number; budget: number }

function guard(st: WalkState, e: { path: string; size: number }) {
  if (++st.entries > MAX_ENTRIES) throw new ArchiveError(`This archive has more than ${MAX_ENTRIES} entries`)
  if (e.size > MAX_ENTRY_BYTES) return `larger than the ${Math.round(MAX_ENTRY_BYTES / 1024 ** 3)} GB limit`
  if (SKIP_NAME.test(e.path)) return 'system file'
  if (NESTED_ARCHIVE.test(e.path)) return 'archive inside an archive'
  return null
}

/** Cut a stream off at `limit` bytes and count what passed through, so a lying header cannot fill the disk. */
async function* capped(src: AsyncIterable<Uint8Array>, limit: number, st: WalkState, what: string): AsyncIterable<Uint8Array> {
  let n = 0
  for await (const chunk of src) {
    n += chunk.byteLength
    if (n > limit) throw new ArchiveError(`${what} is larger than it declared`)
    st.bytes += chunk.byteLength
    if (st.bytes > st.budget) throw new ArchiveError('This archive expands to far more than its own size')
    yield chunk
  }
}

/** yauzl needs to seek; stored files are encrypted, so ranges are decrypted chunk by chunk on demand. */
class StoredReader extends yauzl.RandomAccessReader {
  constructor(private file: StoredFile) { super() }
  _readStreamForRange(start: number, end: number) {
    // Not stream(): that closes the one file handle when its range ends, and yauzl asks for a new range
    // for every header and every entry. Reading in pieces keeps the handle open and memory bounded.
    const file = this.file
    return Readable.from((async function* () {
      for (let p = start; p < end; p += RANGE_STEP) yield await file.read(p, Math.min(end, p + RANGE_STEP))
    })())
  }
}

async function walkZip(file: StoredFile, visit: Visitor, st: WalkState) {
  const reader = new StoredReader(file)
  const zip = await new Promise<yauzl.ZipFile>((res, rej) => {
    yauzl.fromRandomAccessReader(reader, file.size, { lazyEntries: true, autoClose: false, validateEntrySizes: true, decodeStrings: false }, (err, z) => (err ? rej(new ArchiveError(`Not a readable zip: ${err.message}`)) : res(z!)))
  })
  try {
    for (;;) {
      const entry = await new Promise<yauzl.Entry | null>((res, rej) => {
        const onEntry = (e: yauzl.Entry) => { cleanup(); res(e) }
        const onEnd = () => { cleanup(); res(null) }
        const onErr = (e: Error) => { cleanup(); rej(new ArchiveError(`Damaged zip: ${e.message}`)) }
        const cleanup = () => { zip.off('entry', onEntry); zip.off('end', onEnd); zip.off('error', onErr) }
        zip.on('entry', onEntry); zip.on('end', onEnd); zip.on('error', onErr)
        zip.readEntry()
      })
      if (!entry) return
      // decodeStrings is off so one hostile name cannot abort the whole archive: yauzl would raise
      // on it, where normaliseEntryPath just drops that entry and keeps reading the rest.
      const raw = Buffer.from(entry.fileName as unknown as Uint8Array).toString('utf8')
      if (raw.endsWith('/')) continue
      // Unix mode is in the top 16 bits of the external attributes; S_IFLNK (0xa000) means a symlink.
      if (((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000) continue
      const path = normaliseEntryPath(raw)
      if (!path) continue
      const size = Number(entry.uncompressedSize)
      if (guard(st, { path, size })) continue
      const open = async () => {
        const rs = await new Promise<Readable>((res, rej) => zip.openReadStream(entry, (err, s) => (err ? rej(new ArchiveError(err.message)) : res(s!))))
        return capped(rs as AsyncIterable<Uint8Array>, size, st, path)
      }
      if ((await visit({ path, name: path.split('/').pop()!, size, mtimeMs: entry.getLastModDate?.()?.getTime() ?? null, open })) === false) return
    }
  } finally {
    zip.close()
  }
}

async function walkTar(file: StoredFile, gzip: boolean, visit: Visitor, st: WalkState) {
  const extract = tar.extract()
  let src: Readable = Readable.fromWeb(file.stream() as never)
  if (gzip) src = src.pipe(createGunzip())
  src.on('error', (e) => extract.destroy(e))
  src.pipe(extract)
  try {
    for await (const entry of extract) {
      const h = entry.header
      if (h.type !== 'file') { entry.resume(); continue }
      const path = normaliseEntryPath(h.name)
      const size = Number(h.size ?? 0)
      if (!path || guard(st, { path, size })) { entry.resume(); continue }
      let consumed = false
      const open = async () => { consumed = true; return capped(entry as AsyncIterable<Uint8Array>, size, st, path) }
      const go = await visit({ path, name: path.split('/').pop()!, size, mtimeMs: h.mtime ? h.mtime.getTime() : null, open })
      if (!consumed) entry.resume()
      if (go === false) return
    }
  } catch (e: any) {
    throw e instanceof ArchiveError ? e : new ArchiveError(`Damaged archive: ${e?.message ?? e}`)
  } finally {
    extract.destroy()
  }
}

/**
 * Walk one archive (or a single media file). The archive's own size sets the expansion budget.
 */
export async function walkArchive(src: ArchiveSource, kind: ArchiveKind, name: string, visit: Visitor): Promise<void> {
  const file = await openSource(src)
  const st: WalkState = { entries: 0, bytes: 0, budget: Math.max(64 * 1024 * 1024, file.size * MAX_EXPANSION_RATIO) }
  try {
    if (kind === 'zip') return await walkZip(file, visit, st)
    if (kind === 'tar') return await walkTar(file, !name.toLowerCase().endsWith('.tar'), visit, st)
    const path = normaliseEntryPath(name) ?? 'file'
    await visit({ path, name: path.split('/').pop()!, size: file.size, mtimeMs: null, open: async () => file.stream() as unknown as AsyncIterable<Uint8Array> })
  } finally {
    await file.close()
  }
}

/** Read a small sidecar out of an archive entry. Returns null when it is too big to be metadata. */
export async function readSidecar(e: ArchiveEntry): Promise<string | null> {
  if (e.size > MAX_SIDECAR_BYTES) return null
  const parts: Buffer[] = []
  let n = 0
  for await (const chunk of await e.open()) {
    n += chunk.byteLength
    if (n > MAX_SIDECAR_BYTES) return null
    parts.push(Buffer.from(chunk))
  }
  return Buffer.concat(parts).toString('utf8')
}

export type FolderFile = { path: string; relPath: string; size: number; kind: ArchiveKind }

/**
 * Every readable file under `root`, for the server-folder import. Symlinks are refused outright (both the
 * entries and the root itself), and every result is checked to still be inside the real root afterwards,
 * so a link planted in the folder cannot reach the rest of the disk.
 */
export async function listFolder(root: string, limit = 50_000): Promise<FolderFile[]> {
  const real = await realpath(root)
  const out: FolderFile[] = []
  const inside = (p: string) => {
    const rel = relative(real, p)
    return rel !== '' && !rel.startsWith('..') && !rel.startsWith(`..${sep}`)
  }
  const walk = async (dir: string, depth: number) => {
    if (depth > 12 || out.length >= limit) return
    const items = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const it of items) {
      if (out.length >= limit) return
      const abs = resolve(dir, it.name)
      if (!inside(abs) || SKIP_NAME.test(it.name)) continue
      const st = await lstat(abs).catch(() => null)
      if (!st || st.isSymbolicLink()) continue
      if (st.isDirectory()) { await walk(abs, depth + 1); continue }
      if (!st.isFile()) continue
      out.push({ path: abs, relPath: relative(real, abs).split(sep).join('/'), size: st.size, kind: archiveKind(it.name) ?? 'file' })
    }
  }
  await walk(real, 0)
  out.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return out
}

/** The folder a user's server-side import files live in: one subfolder per user, never a path they chose. */
export const userImportDir = (base: string, userId: string) => join(base, userId)
