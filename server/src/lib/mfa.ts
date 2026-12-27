import { and, eq, inArray, isNull } from 'drizzle-orm'
import { Secret, TOTP } from 'otpauth'
import QRCode from 'qrcode'
import { db, schema } from '../db'
import { randomBytes } from 'node:crypto'
import { decrypt, tokenHash, upgradeTokenHash, sha256 } from './crypto'
import { getSettings } from './settings'

const totp = (secret: string, label = '') => new TOTP({ issuer: 'PhotoX', label, algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) })

export async function newTotpSecret(email: string) {
  const secret = new Secret({ size: 20 }).base32
  const { server } = await getSettings()
  const t = new TOTP({ issuer: server.name || 'PhotoX', label: email, secret: Secret.fromBase32(secret) })
  const uri = t.toString()
  const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1, width: 220 })
  return { secret, uri, qrSvg }
}

export function verifyTotp(encryptedSecret: string | null, code: string): boolean {
  if (!encryptedSecret) return false
  const clean = code.replace(/\s|-/g, '')
  if (!/^\d{6}$/.test(clean)) return false
  return totp(decrypt(encryptedSecret)).validate({ token: clean, window: 1 }) !== null
}

const normalizeRecovery = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, '')
/** Keyed and bound to the user, so a code row can't be moved to another account in the database. */
const codeHash = (userId: string, normalized: string) => tokenHash(`${userId}:${normalized}`)

export async function generateRecoveryCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, () => {
    const s = randomBytes(5).toString('hex')
    return `${s.slice(0, 5)}-${s.slice(5)}`
  })
  await db.delete(schema.recoveryCodes).where(eq(schema.recoveryCodes.userId, userId))
  await db.insert(schema.recoveryCodes).values(codes.map((c) => ({ userId, codeHash: codeHash(userId, normalizeRecovery(c)) })))
  return codes
}

export async function useRecoveryCode(userId: string, code: string): Promise<boolean> {
  const n = normalizeRecovery(code)
  if (n.length !== 10) return false
  const r = await db.update(schema.recoveryCodes).set({ usedAt: new Date() })
    // Codes made before v0.5 were upgraded in place without the user binding.
    .where(and(eq(schema.recoveryCodes.userId, userId), inArray(schema.recoveryCodes.codeHash, [codeHash(userId, n), upgradeTokenHash(sha256(n))]), isNull(schema.recoveryCodes.usedAt)))
    .returning({ id: schema.recoveryCodes.id })
  return r.length > 0
}

/** Accepts a 6-digit TOTP code or a recovery code. */
export async function verifySecondFactor(user: { id: string; mfaSecret: string | null }, code: string) {
  return verifyTotp(user.mfaSecret, code) || (await useRecoveryCode(user.id, code))
}
