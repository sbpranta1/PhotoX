/**
 * Helpers for native-app sign-in through the system browser (see routes/auth.ts, Google sign-in).
 * Kept free of database imports so the unit tests can load them.
 */
import { createHash } from 'node:crypto'

/** Where the browser goes back to after an app sign-in. Fixed list: the state can only name a key. */
export const APP_SCHEMES = { photox: 'photox://auth' } as const
export type AppScheme = keyof typeof APP_SCHEMES

/** RFC 7636 verifier / challenge alphabet and length. */
export const PKCE = /^[A-Za-z0-9._~-]{43,128}$/
export const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

/** One-time codes already redeemed, kept until they expire anyway (single server process; a restart expires them too). */
const used = new Map<string, number>()
export function claimAppCode(jti: string, exp: number, nowSec = Date.now() / 1000) {
  for (const [k, e] of used) if (e < nowSec) used.delete(k)
  if (used.has(jti)) return false
  used.set(jti, exp)
  return true
}
