import { z } from '@hono/zod-openapi'
import { desc, eq } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Passkey, User } from '../db/schema'
import { claimAppCode } from './appauth'
import { audit } from './audit'
import { verifyPassword } from './auth'
import type { Ctx } from './context'
import { verifyTicket } from './crypto'
import { fail } from './errors'
import { passkeySealOk, reportViolation } from './integrity'
import { verifySecondFactor } from './mfa'
import { hit, reset } from './ratelimit'

/** A passkey row whose seal does not verify is treated as absent, and reported. */
export async function userPasskeys(userId: string): Promise<Passkey[]> {
  const rows = await db.select().from(schema.passkeys).where(eq(schema.passkeys.userId, userId)).orderBy(desc(schema.passkeys.createdAt))
  return rows.filter((p) => {
    if (passkeySealOk(p)) return true
    reportViolation('passkey', p.id)
    return false
  })
}

export const ReauthBody = z.object({
  password: z.string().max(500).optional(),
  code: z.string().max(20).optional().openapi({ description: 'A code from your authenticator app, or a recovery code' }),
  ticket: z.string().max(2048).optional().openapi({ description: 'From /passkeys/reauth/verify: proof you just used an existing passkey' }),
})

export const REAUTH_DESCRIPTION = 'Needs a recent re-authentication: your password, a two-factor code, or a ticket from /passkeys/reauth/verify.'

type ReauthTicket = { uid: string; purpose: string; jti: string; exp: number }

/**
 * The bar for anything that hands out a new way into the account or destroys it: adding a passkey,
 * turning two-factor off, changing the Locked folder PIN, deleting the account. Prove it is really
 * you, with your password, a second-factor code, or a passkey you already have.
 */
/** How recent a sign-in must be for an account with no password, code or passkey to do something irreversible. */
export const FRESH_SIGN_IN_MS = 10 * 60_000

export async function requireRecentAuth(c: Ctx, u: User, b: z.infer<typeof ReauthBody>, opts: { irreversible?: boolean } = {}) {
  const limit = hit(`reauth:${u.id}`, 10, 15 * 60_000)
  if (!limit.ok) fail(429, 'RATE_LIMITED', `Too many attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minutes.`)
  if (b.ticket) {
    const t = verifyTicket<ReauthTicket>(b.ticket)
    if (t && t.purpose === 'passkey-reauth' && t.uid === u.id && claimAppCode(t.jti, t.exp)) { reset(`reauth:${u.id}`); return }
  }
  if (b.password && u.passwordHash && (await verifyPassword(b.password, u.passwordHash))) { reset(`reauth:${u.id}`); return }
  if (b.code && u.mfaEnabled && (await verifySecondFactor(u, b.code))) { reset(`reauth:${u.id}`); return }
  // An account with neither a password nor two-factor (Google-only, no passkey yet) has nothing
  // stronger to ask for than the session it is already using.
  // For something that cannot be undone, the session itself must be fresh: a stolen, long-lived token is
  // not enough to destroy the library. API keys (no session) never qualify.
  if (!u.passwordHash && !u.mfaEnabled && (await userPasskeys(u.id)).length === 0) {
    if (!opts.irreversible) return
    const sid = c.get('sessionId')
    const [row] = sid ? await db.select({ createdAt: schema.sessions.createdAt }).from(schema.sessions).where(eq(schema.sessions.id, sid)).limit(1) : []
    if (row && Date.now() - row.createdAt.getTime() <= FRESH_SIGN_IN_MS) { reset(`reauth:${u.id}`); return }
    await audit(c, 'passkey.reauth.failed')
    fail(403, 'REAUTH_REQUIRED', 'For your safety, sign out and sign in with Google again, then do this within 10 minutes', { freshSignIn: true })
  }
  await audit(c, 'passkey.reauth.failed')
  fail(403, 'REAUTH_REQUIRED', 'Confirm it is you with your password, a verification code or an existing passkey')
}
