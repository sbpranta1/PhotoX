/**
 * Encrypted file format used for every stored photo, video, thumbnail and transcoded copy.
 *
 *   header (96 bytes)
 *     0  "PXE1"          magic
 *     4  u8   version (1)
 *     5  u8   rewrites: times a cut-off upload chunk was written again (0 for normal files)
 *     6  u16  reserved
 *     8  u32  chunk size (plaintext bytes per chunk, 1 MiB)
 *     12 u64  plaintext size
 *     20 8B   nonce prefix (random per file)
 *     28 12B  IV used to wrap the file key
 *     40 32B  file key, wrapped with the vault "files" key (AES-256-GCM, AAD = bytes 0..28)
 *     72 16B  wrap tag
 *     88 8B   reserved
 *   chunks: AES-256-GCM(file key, nonce = prefix ‖ u32 index, AAD = u32 index ‖ u8 last) ‖ 16-byte tag
 *     A chunk written again after an interrupted upload uses attempt a = rewrites, mixed into the nonce
 *     (first prefix byte XOR a), so no nonce is ever used twice with different data.
 *
 * Every chunk is authenticated, the last one is marked, and the header (including the size) is bound to the
 * key, so a flipped bit, a swapped chunk, or a truncated file is detected instead of returning wrong bytes.
 * Random access works chunk by chunk, so seeking in a 5 GB video only decrypts the 1 MiB pieces it needs.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { open, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { subkey, VaultSealedError } from './vault'

export const MAGIC = Buffer.from('PXE1')
export const HEADER_SIZE = 96
export const CHUNK_SIZE = 1024 * 1024
const TAG = 16
const AAD_END = 28

export class CryptFileError extends Error {}

export type Header = { chunkSize: number; plainSize: number; noncePrefix: Buffer; fileKey: Buffer; id: string; rewrites: number }

const MAX_REWRITES = 255

export const chunkCount = (plainSize: number, chunkSize = CHUNK_SIZE) => Math.max(1, Math.ceil(plainSize / chunkSize))
export const encryptedSize = (plainSize: number, chunkSize = CHUNK_SIZE) => HEADER_SIZE + plainSize + chunkCount(plainSize, chunkSize) * TAG

function buildHeader(plainSize: number, chunkSize: number, noncePrefix: Buffer, fileKey: Buffer, rewrites = 0): Buffer {
  const h = Buffer.alloc(HEADER_SIZE)
  MAGIC.copy(h, 0)
  h.writeUInt8(1, 4)
  h.writeUInt8(rewrites, 5)
  h.writeUInt32BE(chunkSize, 8)
  h.writeBigUInt64BE(BigInt(plainSize), 12)
  noncePrefix.copy(h, 20)
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', subkey('files'), iv)
  c.setAAD(h.subarray(0, AAD_END))
  const wrapped = Buffer.concat([c.update(fileKey), c.final()])
  iv.copy(h, 28)
  wrapped.copy(h, 40)
  c.getAuthTag().copy(h, 72)
  return h
}

export function parseHeader(h: Buffer): Header {
  if (h.length < HEADER_SIZE || !h.subarray(0, 4).equals(MAGIC)) throw new CryptFileError('Not an encrypted PhotoX file')
  if (h.readUInt8(4) !== 1) throw new CryptFileError('Unknown encrypted file version')
  const chunkSize = h.readUInt32BE(8)
  if (chunkSize < 4096 || chunkSize > 64 * 1024 * 1024) throw new CryptFileError('Bad chunk size')
  const plainSize = Number(h.readBigUInt64BE(12))
  const noncePrefix = Buffer.from(h.subarray(20, 28))
  try {
    const d = createDecipheriv('aes-256-gcm', subkey('files'), h.subarray(28, 40))
    d.setAAD(h.subarray(0, AAD_END))
    d.setAuthTag(h.subarray(72, 88))
    const fileKey = Buffer.concat([d.update(h.subarray(40, 72)), d.final()])
    return { chunkSize, plainSize, noncePrefix, fileKey, id: noncePrefix.toString('hex'), rewrites: h.readUInt8(5) }
  } catch (e) {
    if (e instanceof VaultSealedError) throw e
    throw new CryptFileError('Encrypted file header failed verification (wrong vault or tampered file)')
  }
}

const nonce = (prefix: Buffer, i: number, attempt = 0) => {
  const n = Buffer.alloc(12)
  prefix.copy(n, 0)
  n[0] = n[0]! ^ attempt
  n.writeUInt32BE(i, 8)
  return n
}
const aad = (i: number, last: boolean) => { const a = Buffer.alloc(5); a.writeUInt32BE(i, 0); a.writeUInt8(last ? 1 : 0, 4); return a }

export function sealChunk(h: Pick<Header, 'fileKey' | 'noncePrefix'> & { rewrites?: number }, i: number, last: boolean, plain: Uint8Array): Buffer {
  const c = createCipheriv('aes-256-gcm', h.fileKey, nonce(h.noncePrefix, i, h.rewrites ?? 0))
  c.setAAD(aad(i, last))
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
}

export function openChunk(h: Pick<Header, 'fileKey' | 'noncePrefix'> & { rewrites?: number }, i: number, last: boolean, sealed: Buffer): Buffer {
  if (sealed.length < TAG) throw new CryptFileError('Encrypted file is truncated')
  // Normal files only have attempt 0. A resumed upload may hold chunks from later attempts.
  for (let attempt = 0; attempt <= (h.rewrites ?? 0); attempt++) {
    try {
      const d = createDecipheriv('aes-256-gcm', h.fileKey, nonce(h.noncePrefix, i, attempt))
      d.setAAD(aad(i, last))
      d.setAuthTag(sealed.subarray(sealed.length - TAG))
      return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG)), d.final()])
    } catch {}
  }
  throw new CryptFileError(`Encrypted file chunk ${i} failed verification (damaged or tampered)`)
}

async function readExactly(fh: FileHandle, len: number, pos: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(len)
  let got = 0
  while (got < len) {
    const { bytesRead } = await fh.read(buf, got, len - got, pos + got)
    if (bytesRead === 0) throw new CryptFileError('Encrypted file is truncated')
    got += bytesRead
  }
  return buf
}

/** Quick check: does this file start with the PhotoX encryption magic? */
export async function isEncrypted(path: string): Promise<boolean> {
  let fh: FileHandle | null = null
  try {
    fh = await open(path, 'r')
    const b = Buffer.alloc(4)
    const { bytesRead } = await fh.read(b, 0, 4, 0)
    return bytesRead === 4 && b.equals(MAGIC)
  } catch {
    return false
  } finally {
    await fh?.close()
  }
}

export type EncryptedFile = {
  size: number
  /** Stable per stored file; changes when the file is replaced. */
  id: string
  /** Plaintext bytes [start, end] (inclusive) as a stream. Only the chunks covering the range are decrypted. */
  stream(start?: number, end?: number): ReadableStream<Uint8Array>
  /** Plaintext bytes [start, end) into memory. */
  read(start: number, end: number): Promise<Buffer>
  close(): Promise<void>
}

/** Open an encrypted file and verify its header and length. Remember to close() (streams close it for you). */
export async function openEncrypted(path: string): Promise<EncryptedFile> {
  const fh = await open(path, 'r')
  try {
    const h = parseHeader(await readExactly(fh, HEADER_SIZE, 0))
    const st = await fh.stat()
    if (st.size !== encryptedSize(h.plainSize, h.chunkSize)) throw new CryptFileError('Encrypted file has the wrong length (truncated or padded)')
    const n = chunkCount(h.plainSize, h.chunkSize)
    const sealedLen = (i: number) => (i === n - 1 ? h.plainSize - i * h.chunkSize : h.chunkSize) + TAG
    const readChunk = async (i: number) => openChunk(h, i, i === n - 1, await readExactly(fh, sealedLen(i), HEADER_SIZE + i * (h.chunkSize + TAG)))
    let closed = false
    const close = async () => { if (!closed) { closed = true; await fh.close().catch(() => {}) } }
    const read = async (start: number, end: number) => {
      start = Math.max(0, start); end = Math.min(end, h.plainSize)
      if (end <= start) return Buffer.alloc(0)
      const parts: Buffer[] = []
      for (let i = Math.floor(start / h.chunkSize); i * h.chunkSize < end; i++) {
        const plain = await readChunk(i)
        const off = i * h.chunkSize
        parts.push(plain.subarray(Math.max(0, start - off), Math.min(plain.length, end - off)))
      }
      return Buffer.concat(parts)
    }
    return {
      size: h.plainSize, id: h.id, read, close,
      stream(start = 0, end = h.plainSize - 1) {
        let pos = Math.max(0, start)
        const stop = Math.min(end, h.plainSize - 1) + 1
        return new ReadableStream<Uint8Array>({
          async pull(ctl) {
            try {
              if (pos >= stop) { ctl.close(); await close(); return }
              const i = Math.floor(pos / h.chunkSize)
              const plain = await readChunk(i)
              const off = i * h.chunkSize
              const piece = plain.subarray(pos - off, Math.min(plain.length, stop - off))
              pos += piece.length
              ctl.enqueue(new Uint8Array(piece.buffer, piece.byteOffset, piece.byteLength))
            } catch (e) {
              await close()
              ctl.error(e)
            }
          },
          async cancel() { await close() },
        }, { highWaterMark: 2 })
      },
    }
  } catch (e) {
    await fh.close().catch(() => {})
    throw e
  }
}

export async function readEncrypted(path: string, maxBytes = 4 * 1024 ** 3): Promise<Buffer> {
  const f = await openEncrypted(path)
  try {
    if (f.size > maxBytes) throw new CryptFileError(`File is too large to load into memory (${f.size} bytes)`)
    return await f.read(0, f.size)
  } finally {
    await f.close()
  }
}

/** First `n` plaintext bytes (file type sniffing, EXIF). */
export async function readEncryptedHead(path: string, n: number): Promise<Buffer> {
  const f = await openEncrypted(path)
  try { return await f.read(0, n) } finally { await f.close() }
}

/**
 * Streaming encryptor. Write plaintext in any sized pieces; close() finishes the file.
 * Also captures the first bytes (for file-type checks) and an optional SHA-1 of the plaintext.
 */
export class EncryptWriter {
  private fh: FileHandle | null = null
  private buf = Buffer.allocUnsafe(CHUNK_SIZE)
  private fill = 0
  private index = 0
  private size = 0
  private key = randomBytes(32)
  private prefix = randomBytes(8)
  private hasher: Bun.CryptoHasher | null
  private headBuf: Buffer[] = []
  private headLen = 0
  private pending: Promise<unknown> = Promise.resolve()
  constructor(readonly path: string, opts: { sha1?: boolean; headBytes?: number } = {}) {
    this.hasher = opts.sha1 ? new Bun.CryptoHasher('sha1') : null
    this.headWanted = opts.headBytes ?? 0
  }
  private headWanted: number
  get bytes() { return this.size }
  get head() { return Buffer.concat(this.headBuf) }

  async open() {
    subkey('files') // fail early when sealed
    this.fh = await open(this.path, 'wx', 0o600)
    await this.fh.write(Buffer.alloc(HEADER_SIZE), 0, HEADER_SIZE, 0)
    return this
  }

  private async flushChunk(last: boolean) {
    const sealed = sealChunk({ fileKey: this.key, noncePrefix: this.prefix }, this.index, last, this.buf.subarray(0, this.fill))
    const pos = HEADER_SIZE + this.index * (CHUNK_SIZE + TAG)
    let off = 0
    while (off < sealed.length) off += (await this.fh!.write(sealed, off, sealed.length - off, pos + off)).bytesWritten
    this.index++
    this.fill = 0
  }

  async write(data: Uint8Array) {
    if (!this.fh) throw new Error('EncryptWriter not opened')
    this.size += data.byteLength
    this.hasher?.update(data)
    if (this.headLen < this.headWanted) {
      const take = data.subarray(0, this.headWanted - this.headLen)
      this.headBuf.push(Buffer.from(take)); this.headLen += take.byteLength
    }
    let off = 0
    while (off < data.byteLength) {
      if (this.fill === CHUNK_SIZE) await this.flushChunk(false)
      const n = Math.min(CHUNK_SIZE - this.fill, data.byteLength - off)
      this.buf.set(data.subarray(off, off + n), this.fill)
      this.fill += n; off += n
    }
  }

  /** Finish: writes the last chunk and the real header. Returns plaintext size and SHA-1 (if requested). */
  async close(opts: { sync?: boolean } = {}): Promise<{ size: number; sha1: string | null }> {
    if (!this.fh) throw new Error('EncryptWriter not opened')
    await this.flushChunk(true)
    await this.fh.write(buildHeader(this.size, CHUNK_SIZE, this.prefix, this.key), 0, HEADER_SIZE, 0)
    if (opts.sync) await this.fh.datasync()
    await this.fh.close()
    this.fh = null
    this.key.fill(0)
    return { size: this.size, sha1: this.hasher ? this.hasher.digest('hex') : null }
  }

  async abort() {
    try { await this.fh?.close() } catch {}
    this.fh = null
    this.key.fill(0)
    await rm(this.path, { force: true })
  }
}

const tmpBeside = (path: string) => `${path}.${randomUUID().slice(0, 8)}.part`

/** Encrypt a buffer to `path` (atomically: write beside, then rename). */
export async function writeEncrypted(path: string, data: Uint8Array) {
  const tmp = tmpBeside(path)
  const w = await new EncryptWriter(tmp).open()
  try {
    for (let off = 0; off < data.byteLength; off += 8 * CHUNK_SIZE) await w.write(data.subarray(off, off + 8 * CHUNK_SIZE))
    await w.close()
  } catch (e) {
    await w.abort(); throw e
  }
  await rename(tmp, path)
}

/** Encrypt a stream to `path` (atomically). */
export async function writeEncryptedStream(path: string, src: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>, opts: { sha1?: boolean; sync?: boolean } = {}) {
  const tmp = tmpBeside(path)
  const w = await new EncryptWriter(tmp, { sha1: opts.sha1 }).open()
  try {
    for await (const chunk of src as AsyncIterable<Uint8Array>) await w.write(chunk)
    const r = await w.close({ sync: opts.sync })
    await rename(tmp, path)
    return r
  } catch (e) {
    await w.abort(); throw e
  }
}

/** Encrypt a plaintext file into `dst` (dst may equal src: replaced atomically). */
export async function encryptFile(src: string, dst: string, opts: { sync?: boolean } = {}) {
  return writeEncryptedStream(dst, Bun.file(src).stream(), { sha1: true, sync: opts.sync })
}

/** Decrypt to a plaintext file (only for tools that need a real file). */
export async function decryptToFile(src: string, dst: string) {
  const f = await openEncrypted(src)
  const out = Bun.file(dst).writer({ highWaterMark: 4 * CHUNK_SIZE })
  try {
    for await (const chunk of f.stream() as unknown as AsyncIterable<Uint8Array>) { out.write(chunk); await out.flush() }
    await out.end()
  } catch (e) {
    try { await out.end() } catch {}
    await rm(dst, { force: true })
    throw e
  }
}

/** Plaintext size of an encrypted file (from the verified header), or null if it isn't one. */
export async function plainSizeOf(path: string): Promise<number | null> {
  try {
    const f = await openEncrypted(path)
    await f.close()
    return f.size
  } catch {
    return null
  }
}

/**
 * Resumable upload staging: the file is pre-declared with its final size, then filled in order.
 * Pieces must start on a chunk boundary; a piece cut off half way is trimmed back on the next attempt.
 */
export async function createStaging(path: string, plainSize: number) {
  const key = randomBytes(32), prefix = randomBytes(8)
  const fh = await open(path, 'wx', 0o600)
  try {
    await fh.write(buildHeader(plainSize, CHUNK_SIZE, prefix, key), 0, HEADER_SIZE, 0)
  } finally {
    key.fill(0)
    await fh.close()
  }
}

/**
 * How many plaintext bytes are safely stored (whole chunks that verify). A torn trailing chunk is trimmed,
 * and the header's rewrite counter goes up first, so the chunk is sealed again under a fresh nonce
 * (re-using a GCM nonce for different bytes would leak data and allow forgeries).
 */
export async function stagingOffset(path: string): Promise<number> {
  const fh = await open(path, 'r+')
  try {
    const h = parseHeader(await readExactly(fh, HEADER_SIZE, 0))
    try {
      const st = await fh.stat()
      const full = encryptedSize(h.plainSize, h.chunkSize)
      if (st.size >= full) return h.plainSize
      let whole = Math.floor((st.size - HEADER_SIZE) / (h.chunkSize + TAG))
      // After a crash the last "whole" chunk may be only partly on disk: check that it still decrypts.
      if (whole > 0) {
        const at = HEADER_SIZE + (whole - 1) * (h.chunkSize + TAG)
        try { openChunk(h, whole - 1, false, await readExactly(fh, h.chunkSize + TAG, at)) } catch { whole-- }
      }
      const keep = HEADER_SIZE + whole * (h.chunkSize + TAG)
      if (st.size !== keep) {
        if (h.rewrites >= MAX_REWRITES) throw new CryptFileError('This upload was interrupted too many times. Start it again.')
        await fh.write(buildHeader(h.plainSize, h.chunkSize, h.noncePrefix, h.fileKey, h.rewrites + 1), 0, HEADER_SIZE, 0)
        await fh.sync()
        await fh.truncate(keep)
      }
      return whole * h.chunkSize
    } finally {
      h.fileKey.fill(0)
    }
  } finally {
    await fh.close()
  }
}

/** Sealed chunks are written this many at a time (one system call instead of eight). */
const WRITE_BATCH = 8

/**
 * Append plaintext at `offset` (must equal stagingOffset). Returns the new offset.
 * `onChunk` sees the plaintext of every chunk once it is on disk, in order (used to hash while uploading).
 */
export async function appendStaging(path: string, offset: number, src: ReadableStream<Uint8Array>, onBytes?: (n: number) => void, onChunk?: (plain: Uint8Array) => void): Promise<number> {
  const fh = await open(path, 'r+')
  let fileKey: Buffer | undefined
  try {
    const h = parseHeader(await readExactly(fh, HEADER_SIZE, 0))
    fileKey = h.fileKey
    if (offset % h.chunkSize !== 0) throw new CryptFileError('Upload pieces must start on a chunk boundary')
    const n = chunkCount(h.plainSize, h.chunkSize)
    let index = offset / h.chunkSize
    let pos = offset
    const buf = Buffer.allocUnsafe(h.chunkSize)
    let fill = 0
    const want = (i: number) => (i === n - 1 ? h.plainSize - i * h.chunkSize : h.chunkSize)
    // Sealed chunks waiting to be written, with their plaintext for onChunk. They are contiguous on disk.
    let pending: { sealed: Buffer; len: number; plain: Buffer | null }[] = []
    let pendingAt = HEADER_SIZE + index * (h.chunkSize + TAG)
    const write = async () => {
      if (!pending.length) return
      const all = pending.length === 1 ? pending[0]!.sealed : Buffer.concat(pending.map((p) => p.sealed))
      let off = 0
      while (off < all.length) off += (await fh.write(all, off, all.length - off, pendingAt + off)).bytesWritten
      for (const p of pending) { if (p.plain) onChunk?.(p.plain); pos += p.len }
      pendingAt += all.length
      pending = []
    }
    const seal = async () => {
      const plain = buf.subarray(0, fill)
      // buf is reused for the next chunk, so the plaintext is copied only when someone wants to see it.
      pending.push({ sealed: sealChunk(h, index, index === n - 1, plain), len: fill, plain: onChunk ? Buffer.from(plain) : null })
      index++; fill = 0
      if (pending.length >= WRITE_BATCH) await write()
    }
    try {
      for await (const piece of src as unknown as AsyncIterable<Uint8Array>) {
        onBytes?.(piece.byteLength)
        let off = 0
        while (off < piece.byteLength) {
          if (index >= n) throw new CryptFileError('More data than the declared file size')
          const take = Math.min(want(index) - fill, piece.byteLength - off)
          buf.set(piece.subarray(off, off + take), fill)
          fill += take; off += take
          if (fill === want(index)) await seal()
        }
      }
    } finally {
      // Whole chunks that arrived before a dropped connection are kept, so the resume starts after them.
      await write()
    }
    // A trailing partial chunk is not written: the client resends from the returned offset.
    return pos
  } finally {
    fileKey?.fill(0)
    await fh.close()
  }
}

export async function fileSize(path: string) {
  return (await stat(path)).size
}
