/**
 * Virus scanning with ClamAV (free, open source) through its clamd daemon. We talk the INSTREAM
 * protocol over TCP, so the decrypted bytes go straight from memory to the scanner and never touch disk.
 */
import { connect, type Socket } from 'node:net'

export type ScanResult =
  | { status: 'clean'; scannedBytes: number; partial: boolean }
  | { status: 'infected'; signature: string; scannedBytes: number }
  | { status: 'error'; error: string }

export type ClamTarget = { host: string; port: number; timeoutMs?: number }

export const clamTarget = (): ClamTarget | null => {
  const host = process.env.CLAMAV_HOST?.trim()
  if (!host) return null
  return { host, port: Number(process.env.CLAMAV_PORT ?? 3310), timeoutMs: Number(process.env.CLAMAV_TIMEOUT_MS ?? 10 * 60_000) }
}

function open(t: ClamTarget): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect({ host: t.host, port: t.port })
    s.setTimeout(t.timeoutMs ?? 600_000, () => s.destroy(new Error('ClamAV did not answer in time')))
    s.once('connect', () => resolve(s))
    // A socket can emit several errors (a reset during each pending write); none may crash the server.
    s.on('error', reject)
  })
}

function reply(s: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    s.on('data', (d) => { text += d.toString('utf8') })
    s.once('end', () => resolve(text.replace(/\0/g, '').trim()))
    s.once('close', () => resolve(text.replace(/\0/g, '').trim()))
    s.once('error', reject)
  })
}

const write = (s: Socket, b: Uint8Array) => new Promise<void>((resolve, reject) => {
  s.write(b, (e) => e ? reject(e) : resolve())
})

/** Ask clamd for its version (also proves it is reachable). */
export async function clamVersion(t: ClamTarget): Promise<string> {
  const s = await open({ ...t, timeoutMs: 5000 })
  const r = reply(s)
  s.end('zVERSION\0')
  return r
}

/**
 * Scan a stream. Sends at most `maxBytes` (clamd's StreamMaxLength must be at least this); anything
 * beyond is not scanned and the result says partial: true.
 */
export async function scanStream(t: ClamTarget, src: ReadableStream<Uint8Array>, maxBytes: number): Promise<ScanResult> {
  let s: Socket
  try { s = await open(t) } catch (e: any) { return { status: 'error', error: `Cannot reach ClamAV at ${t.host}:${t.port}: ${e?.message ?? e}` } }
  const answer = reply(s)
  answer.catch(() => {}) // if the stream fails first we return early; never leave a rejection unhandled
  let sent = 0, partial = false
  const reader = src.getReader()
  try {
    await write(s, Buffer.from('zINSTREAM\0'))
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      let piece = value
      if (sent + piece.byteLength > maxBytes) { piece = piece.subarray(0, maxBytes - sent); partial = true }
      for (let off = 0; off < piece.byteLength; off += 1 << 20) {
        const part = piece.subarray(off, off + (1 << 20))
        const len = Buffer.alloc(4); len.writeUInt32BE(part.byteLength, 0)
        await write(s, len); await write(s, part)
      }
      sent += piece.byteLength
      if (partial) break
    }
    await write(s, Buffer.alloc(4))
  } catch (e: any) {
    s.destroy()
    return { status: 'error', error: `ClamAV stream failed: ${e?.message ?? e}` }
  } finally {
    await reader.cancel().catch(() => {})
  }
  let text: string
  try { text = await answer } catch (e: any) { return { status: 'error', error: `ClamAV failed: ${e?.message ?? e}` } } finally { s.destroy() }
  const m = text.match(/^stream: (.+) FOUND$/)
  if (m) return { status: 'infected', signature: m[1]!, scannedBytes: sent }
  if (/^stream: OK$/.test(text)) return { status: 'clean', scannedBytes: sent, partial }
  if (/size limit exceeded/i.test(text)) return { status: 'error', error: 'ClamAV refused the file: raise StreamMaxLength in clamd.conf or lower "scan up to" in PhotoX' }
  return { status: 'error', error: `Unexpected ClamAV answer: ${text || '(empty)'}` }
}
