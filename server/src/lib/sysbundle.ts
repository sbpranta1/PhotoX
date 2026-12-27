/**
 * System bundle: the settings that live on the operating system drive and are needed to rebuild the server
 * after that drive dies (.env with the database password and tunnel token, the installer's answers, LUKS
 * header backups). deploy/host/photox-sysbackup packs them every night and seals them to a public key, so it
 * never needs the passphrase. Only the vault can open a bundle: the private key is derived from the master key.
 *
 * Format PXS1:  "PXS1" | recipient public key (32) | ephemeral public key (32) | nonce (12) | ciphertext | tag (16)
 * The AES-256-GCM key is HKDF-SHA256(X25519(ephemeral, recipient), salt = ephemeral || recipient,
 * info = "photox:system-bundle"). The whole header is authenticated as additional data.
 */
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from '../config'
import * as vault from './vault'

const MAGIC = Buffer.from('PXS1')
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex')
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex')
const HEADER = MAGIC.length + 32 + 32 + 12
const INFO = Buffer.from('photox:system-bundle')
/** Config files and two LUKS headers are a few MB; anything this big is not a bundle. */
export const MAX_BUNDLE_BYTES = 256 * 1024 * 1024
export const PUBLIC_KEY_FILE = 'system-backup.pub'
const KEY_LINE = /^photox-system-key 1 ([0-9a-f-]{36}) ([A-Za-z0-9+/]{43}=)$/

export type SystemKeys = { privateKey: KeyObject; publicRaw: Buffer }

export function keysFromSeed(seed: Buffer): SystemKeys {
  if (seed.length !== 32) throw new Error('seed must be 32 bytes')
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_X25519, seed]), format: 'der', type: 'pkcs8' })
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer
  return { privateKey, publicRaw: Buffer.from(spki.subarray(-32)) }
}

const publicKeyObject = (raw: Buffer) => createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' })

export const formatKeyLine = (vaultId: string, publicRaw: Buffer) => `photox-system-key 1 ${vaultId} ${publicRaw.toString('base64')}`

export function parseKeyLine(text: string): { vaultId: string; publicRaw: Buffer } {
  const m = KEY_LINE.exec(text.trim())
  if (!m) throw new Error('Not a PhotoX system backup key (expected "photox-system-key 1 <vault id> <key>")')
  return { vaultId: m[1], publicRaw: Buffer.from(m[2], 'base64') }
}

function aesKey(shared: Buffer, eph: Buffer, recipient: Buffer) {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([eph, recipient]), INFO, 32))
}

export function seal(recipientRaw: Buffer, plain: Buffer): Buffer {
  if (recipientRaw.length !== 32) throw new Error('bad public key')
  if (plain.length > MAX_BUNDLE_BYTES) throw new Error('bundle too large')
  const e = generateKeyPairSync('x25519')
  const ephRaw = Buffer.from((e.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32))
  const shared = diffieHellman({ privateKey: e.privateKey, publicKey: publicKeyObject(recipientRaw) })
  const key = aesKey(shared, ephRaw, recipientRaw)
  shared.fill(0)
  const nonce = randomBytes(12)
  const header = Buffer.concat([MAGIC, recipientRaw, ephRaw, nonce])
  const c = createCipheriv('aes-256-gcm', key, nonce)
  c.setAAD(header)
  const out = Buffer.concat([header, c.update(plain), c.final(), c.getAuthTag()])
  key.fill(0)
  return out
}

/** The public key a bundle was sealed to (no secret needed). */
export function recipientOf(data: Buffer): Buffer {
  if (data.length < HEADER + 16 || !data.subarray(0, 4).equals(MAGIC)) throw new Error('Not a PhotoX system bundle')
  return Buffer.from(data.subarray(4, 36))
}

export function open(keys: SystemKeys, data: Buffer): Buffer {
  const recipient = recipientOf(data)
  if (!recipient.equals(keys.publicRaw)) throw new Error('This bundle was made for a different PhotoX vault')
  const eph = data.subarray(36, 68)
  const nonce = data.subarray(68, HEADER)
  const shared = diffieHellman({ privateKey: keys.privateKey, publicKey: publicKeyObject(Buffer.from(eph)) })
  const key = aesKey(shared, Buffer.from(eph), recipient)
  shared.fill(0)
  try {
    const d = createDecipheriv('aes-256-gcm', key, nonce)
    d.setAAD(data.subarray(0, HEADER))
    d.setAuthTag(data.subarray(data.length - 16))
    return Buffer.concat([d.update(data.subarray(HEADER, data.length - 16)), d.final()])
  } catch {
    throw new Error('The bundle is damaged or was changed')
  } finally {
    key.fill(0)
  }
}

/** Needs the unlocked vault. */
export const vaultSystemKeys = (): SystemKeys => keysFromSeed(vault.subkey('system'))

/**
 * Publish the public key in the data folder (written on every unlock, so it is there for the nightly host job
 * even while the server is locked). It is public: it can only seal bundles, never open them.
 */
export async function writeSystemPublicKey(dir = config.dataDir) {
  const line = formatKeyLine(vault.vaultId()!, vaultSystemKeys().publicRaw) + '\n'
  const file = join(dir, PUBLIC_KEY_FILE)
  const old = await readFile(file, 'utf8').catch(() => '')
  if (old === line) return
  await writeFile(`${file}.tmp`, line, { mode: 0o644 })
  await rename(`${file}.tmp`, file)
}
