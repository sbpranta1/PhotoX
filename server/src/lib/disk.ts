/**
 * Client for the host helper that keeps the database on its own LUKS-encrypted volume
 * (deploy/host/photox-disk). The volume is opened with a key derived from the vault, so the one passphrase
 * typed on the unlock page opens both. Protocol: one line per connection.
 *
 *   OPEN <base64 key>   ->  OK opened <token> | OK already-open <token> | OK not-configured | ERR <message>
 *   CLOSE <token>       ->  OK closed | OK not-configured | ERR <message>
 *
 * The helper checks the key with cryptsetup itself. Closing needs the random token it handed out when the
 * key last opened the volume (the key itself is wiped when PhotoX locks), so whoever else can reach the
 * socket can neither open the volume nor shut the database down.
 */
import { connect, type Socket } from 'node:net'
import { config } from '../config'
import { fail } from './errors'

export const diskEnabled = () => !!config.diskSocket
let closeToken = ''

function talk(line: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const target = config.diskSocket
    const tcp = /^tcp:\/\/([^:/]+):(\d+)$/.exec(target)
    let s: Socket
    try {
      s = tcp ? connect(Number(tcp[2]), tcp[1]) : connect(target)
    } catch (e) {
      return reject(e)
    }
    let buf = ''
    let done = false
    const finish = (err: Error | null, value?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      s.destroy()
      if (err) reject(err); else resolve(value!)
    }
    const timer = setTimeout(() => finish(new Error('the disk helper did not answer in time')), timeoutMs)
    s.setEncoding('utf8')
    s.on('connect', () => s.write(line + '\n'))
    s.on('data', (d: string) => {
      buf += d
      if (buf.length > 4096) return finish(new Error('the disk helper sent too much data'))
      const nl = buf.indexOf('\n')
      if (nl >= 0) finish(null, buf.slice(0, nl).trim())
    })
    s.on('end', () => finish(buf ? null : new Error('the disk helper closed the connection'), buf.trim()))
    s.on('error', (e) => finish(e))
  })
}

function check(answer: string, what: string): string {
  if (answer.startsWith('OK')) return answer.slice(2).trim()
  const msg = answer.startsWith('ERR') ? answer.slice(3).trim() : `unexpected answer "${answer.slice(0, 80)}"`
  return fail(503, 'DISK_UNAVAILABLE', `The encrypted database disk could not be ${what}: ${msg}`)
}

/** Ask the host to open the database volume. Throws a 503 ApiError when it can't. */
export async function openDisk(key: Buffer): Promise<string> {
  let answer: string
  try {
    answer = await talk(`OPEN ${key.toString('base64')}`, 60_000)
  } catch (e: any) {
    fail(503, 'DISK_UNAVAILABLE', `The encrypted database disk could not be opened: the host helper is not reachable (${e?.code ?? e?.message ?? e}). On the server run: sudo systemctl status photox-disk.socket`)
  }
  const [how = '', token = ''] = check(answer!, 'opened').split(/\s+/)
  if (/^[0-9a-f]{64}$/.test(token)) closeToken = token
  return how
}

/** Ask the host to stop the database and close the volume. Never throws (locking must always work). */
export async function closeDisk(): Promise<void> {
  try {
    const a = await talk(closeToken ? `CLOSE ${closeToken}` : 'CLOSE', 60_000)
    if (!a.startsWith('OK')) console.error(`[disk] closing the database disk failed: ${a}`)
    else closeToken = ''
  } catch (e: any) {
    console.error(`[disk] closing the database disk failed: ${e?.message ?? e}`)
  }
}
