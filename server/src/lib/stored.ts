/**
 * Reading and writing files in the library. Everything stored is encrypted (lib/cryptfile.ts); files left
 * from before v0.5 are read as plain files until the background job has encrypted them.
 */
import { mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { CryptFileError, isEncrypted, openEncrypted, readEncrypted, writeEncrypted, type EncryptedFile } from './cryptfile'

let plaintextAllowed = false
/** True while the library still has files from before encryption (set from the migration state). */
export const allowPlaintext = (v: boolean) => { plaintextAllowed = v }
export const plaintextIsAllowed = () => plaintextAllowed

export type StoredFile = Pick<EncryptedFile, 'size' | 'id' | 'stream' | 'read' | 'close'> & { encrypted: boolean }

async function openPlain(path: string): Promise<StoredFile> {
  const f = Bun.file(path)
  const size = f.size
  return {
    size, encrypted: false, id: `p${size.toString(36)}-${Math.floor(f.lastModified).toString(36)}`,
    stream: (start = 0, end = size - 1) => f.slice(start, end + 1).stream(),
    read: async (start, end) => Buffer.from(await f.slice(start, end).arrayBuffer()),
    close: async () => {},
  }
}

/** Open a stored file. Throws ENOENT-style errors when missing. */
export async function openStored(path: string): Promise<StoredFile> {
  if (await isEncrypted(path)) return { ...(await openEncrypted(path)), encrypted: true }
  await stat(path) // missing -> throws
  if (!plaintextAllowed) throw new CryptFileError(`Refusing to read an unencrypted file: ${path}`)
  return openPlain(path)
}

export async function storedExists(path: string): Promise<boolean> {
  try { await stat(path); return true } catch { return false }
}

export async function readStored(path: string, maxBytes?: number): Promise<Buffer> {
  if (await isEncrypted(path)) return readEncrypted(path, maxBytes)
  if (!plaintextAllowed) throw new CryptFileError(`Refusing to read an unencrypted file: ${path}`)
  const f = Bun.file(path)
  if (maxBytes !== undefined && f.size > maxBytes) throw new CryptFileError(`File is too large to load into memory (${f.size} bytes)`)
  return Buffer.from(await f.arrayBuffer())
}

/** Plaintext size, or null if the file is missing or unreadable. */
export async function storedSize(path: string): Promise<number | null> {
  try {
    const f = await openStored(path)
    await f.close()
    return f.size
  } catch {
    return null
  }
}

export async function writeStored(path: string, data: Uint8Array) {
  await mkdir(dirname(path), { recursive: true })
  await writeEncrypted(path, data)
}

/**
 * Read the first piece of a stream before answering, so a damaged or tampered file fails with a
 * clean error status instead of a 200 that breaks halfway (most thumbnails and photos are one chunk).
 */
export async function primed(src: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  const reader = src.getReader()
  let first: { done: boolean; value?: Uint8Array }
  try { first = await reader.read() } catch (e) { reader.releaseLock(); throw e }
  let head: Uint8Array | null = first.done ? null : first.value ?? null
  return new ReadableStream<Uint8Array>({
    async pull(ctl) {
      if (head) { ctl.enqueue(head); head = null; return }
      try {
        const { value, done } = await reader.read()
        if (done) ctl.close(); else ctl.enqueue(value)
      } catch (e) { ctl.error(e) }
    },
    async cancel(reason) { await reader.cancel(reason).catch(() => {}) },
  }, { highWaterMark: 0 })
}
