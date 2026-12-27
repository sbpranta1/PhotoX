/**
 * Disaster recovery without the server running.
 *
 *   bun scripts/vault-decrypt.ts <encrypted file> <output file>
 *     Get a plain copy of one encrypted PhotoX file (restoring the database dump, pulling a photo out by hand).
 *
 *   bun scripts/vault-decrypt.ts --disk-key
 *     Print the key for the encrypted database disk (base64, one line) and nothing else on stdout.
 *     Used by deploy/host/photox-disk; the passphrase is read from the first line of stdin.
 *
 * Needs the vault file (data/vault.json, or a .photox-vault.json copy from a storage folder via
 * PHOTOX_VAULT_COPY_DIR) and the passphrase or recovery key, typed when asked (or PHOTOX_PASSPHRASE).
 */
import { existsSync } from 'node:fs'
import { decryptToFile, isEncrypted } from '../src/lib/cryptfile'
import * as vault from '../src/lib/vault'

const args = process.argv.slice(2)
const diskKey = args[0] === '--disk-key'
const [src, dst] = args
if (!diskKey && (!src || !dst)) {
  console.error('usage: bun scripts/vault-decrypt.ts <encrypted file> <output file>\n       bun scripts/vault-decrypt.ts --disk-key   (passphrase on stdin)')
  process.exit(2)
}
if (!diskKey) {
  if (existsSync(dst!)) { console.error(`${dst} already exists; not overwriting`); process.exit(2) }
  if (!(await isEncrypted(src!))) { console.error(`${src} is not an encrypted PhotoX file`); process.exit(1) }
}

async function firstStdinLine(): Promise<string> {
  for await (const line of console) return line
  return ''
}

const copies = process.env.PHOTOX_VAULT_COPY_DIR ? [process.env.PHOTOX_VAULT_COPY_DIR] : []
if ((await vault.loadVault(copies)) === 'uninitialized') { console.error('No vault file found (data/vault.json or PHOTOX_VAULT_COPY_DIR)'); process.exit(1) }
const secret = (process.env.PHOTOX_PASSPHRASE ?? (diskKey ? await firstStdinLine() : prompt('Passphrase or recovery key:')) ?? '').trim()
if (!secret) { console.error('No passphrase given'); process.exit(1) }
const r = await vault.unlock(secret)
if (!r.ok) { console.error('Wrong passphrase or recovery key'); process.exit(1) }
if (diskKey) {
  process.stdout.write(vault.subkey('disk').toString('base64') + '\n')
} else {
  await decryptToFile(src!, dst!)
  console.log(`Wrote ${dst}`)
}
await vault.lock()
