import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { config } from '../config'
import { subkey } from './vault'

// Keys from before the vault existed (v0.4 and older). Only used to read and upgrade old values.
const legacyEncKey = createHash('sha256').update(`${config.appSecret}:enc`).digest()
/** Old (v1) values are only readable during the one-off upgrade, so a value planted with APP_SECRET is refused later. */
let legacyReadable = false
export const allowLegacySecrets = (v: boolean) => { legacyReadable = v }

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/**
 * Hash a secret token (session, API key, invite, recovery code, share link) for storage. Keyed with a vault key,
 * so someone who edits the database can't make up a token that works. `h1:` marks the keyed form;
 * the old form was plain sha256(token), which upgrades in place as HMAC(sha256(token)).
 */
export const tokenHash = (token: string) => upgradeTokenHash(sha256(token))
export const upgradeTokenHash = (legacySha256: string) => `h1:${createHmac('sha256', subkey('tokens')).update(legacySha256).digest('hex')}`

/** AES-256-GCM with the vault "secrets" key. Output: enc:v2:<iv>.<tag>.<ciphertext> (base64url) */
export function encrypt(plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', subkey('secrets'), iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return `enc:v2:${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`
}

export function decrypt(value: string): string {
  const v2 = value.startsWith('enc:v2:'), v1 = value.startsWith('enc:v1:')
  if (!v1 && !v2) return value
  if (v1 && !legacyReadable) throw new Error('Refusing an old-format secret: it was not upgraded when the vault was created')
  const [iv, tag, ct] = value.slice(7).split('.').map((p) => Buffer.from(p, 'base64url'))
  const d = createDecipheriv('aes-256-gcm', v2 ? subkey('secrets') : legacyEncKey, iv)
  d.setAuthTag(tag)
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8')
}

/** Re-encrypt an old (v1) value with the vault key; other values are returned unchanged. */
export const reencrypt = (value: string | null) => (value && value.startsWith('enc:v1:') ? encrypt(decrypt(value)) : value)

/** Small signed, expiring tokens (MFA tickets, OAuth state). */
export function signTicket(data: Record<string, unknown>, ttlSec: number): string {
  const body = Buffer.from(JSON.stringify({ ...data, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url')
  const mac = createHmac('sha256', subkey('tickets')).update(body).digest('base64url')
  return `${body}.${mac}`
}

export function verifyTicket<T = Record<string, unknown>>(ticket: string): T | null {
  const [body, mac] = ticket.split('.')
  if (!body || !mac) return null
  const expected = createHmac('sha256', subkey('tickets')).update(body).digest()
  const given = Buffer.from(mac, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  if (typeof data.exp !== 'number' || data.exp < Date.now() / 1000) return null
  return data as T
}

/** Tamper seal for a database row: HMAC over the listed values with the vault "integrity" key. */
export function rowSeal(kind: string, values: unknown[]): string {
  return createHmac('sha256', subkey('integrity')).update(JSON.stringify([kind, ...values])).digest('base64url')
}

export function checkSeal(seal: string | null | undefined, kind: string, values: unknown[]): boolean {
  if (!seal) return false
  const a = Buffer.from(seal), b = Buffer.from(rowSeal(kind, values))
  return a.length === b.length && timingSafeEqual(a, b)
}
