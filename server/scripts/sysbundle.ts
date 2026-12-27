/**
 * System bundle tool. deploy/host/photox-sysbackup runs it in a throw-away photox container (no network).
 *
 *   bun scripts/sysbundle.ts seal "<key line>"     < plain > sealed
 *     Seal a bundle to the public key from data/system-backup.pub. Needs no passphrase.
 *
 *   bun scripts/sysbundle.ts open <sealed file>    > plain
 *     Open a bundle. Needs the vault file (PHOTOX_DATA_DIR/vault.json) and the passphrase or recovery key:
 *     the first line of stdin, or PHOTOX_PASSPHRASE.
 *
 *   bun scripts/sysbundle.ts recipient <sealed file>
 *     Print the public key a bundle was sealed to (base64).
 */
import { readFile } from 'node:fs/promises'
import { MAX_BUNDLE_BYTES, open, parseKeyLine, recipientOf, seal, vaultSystemKeys } from '../src/lib/sysbundle'
import * as vault from '../src/lib/vault'

const [cmd, arg] = process.argv.slice(2)
const fail = (msg: string, code = 1): never => { console.error(`sysbundle: ${msg}`); process.exit(code) }

async function readStdin(): Promise<Buffer> {
  const parts: Buffer[] = []
  let n = 0
  for await (const chunk of Bun.stdin.stream()) {
    n += chunk.length
    if (n > MAX_BUNDLE_BYTES) fail('input too large')
    parts.push(Buffer.from(chunk))
  }
  return Buffer.concat(parts)
}

async function firstStdinLine(): Promise<string> {
  for await (const line of console) return line
  return ''
}

async function readBundle(path: string | undefined) {
  if (!path) fail('missing file name', 2)
  const data = await readFile(path!).catch((e) => fail(`cannot read ${path}: ${e?.code ?? e}`))
  if (data.length > MAX_BUNDLE_BYTES + 100) fail('file too large to be a bundle')
  return data
}

switch (cmd) {
  case 'seal': {
    if (!arg) fail('usage: sysbundle.ts seal "<key line>" < plain > sealed', 2)
    let key: Buffer
    try { key = parseKeyLine(arg!).publicRaw } catch (e: any) { fail(e.message) }
    const plain = await readStdin()
    if (!plain.length) fail('nothing on stdin')
    await Bun.write(Bun.stdout, seal(key!, plain))
    break
  }
  case 'recipient': {
    const data = await readBundle(arg)
    try { console.log(recipientOf(data).toString('base64')) } catch (e: any) { fail(e.message) }
    break
  }
  case 'open': {
    const data = await readBundle(arg)
    try { recipientOf(data) } catch (e: any) { fail(e.message) }
    if ((await vault.loadVault([])) === 'uninitialized') fail('no vault file found (vault.json in PHOTOX_DATA_DIR)')
    const secret = (process.env.PHOTOX_PASSPHRASE ?? (await firstStdinLine())).trim()
    if (!secret) fail('no passphrase given')
    const r = await vault.unlock(secret)
    if (!r.ok) fail('wrong passphrase or recovery key')
    let plain: Buffer
    try { plain = open(vaultSystemKeys(), data) } catch (e: any) { await vault.lock(); fail(e.message) }
    await vault.lock()
    await Bun.write(Bun.stdout, plain!)
    break
  }
  default:
    fail('usage: sysbundle.ts seal "<key line>" | open <file> | recipient <file>', 2)
}
