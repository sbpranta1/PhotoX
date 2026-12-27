/**
 * Tamper seals for the rows that decide who can sign in and what they may do.
 *
 * Each sealed row carries an HMAC of its security-relevant columns, keyed by the vault. Someone who edits
 * the database directly (to set their own password hash, make themselves admin, switch off two-factor,
 * link their Google account, or point a session at another user) can't produce a matching seal without the
 * vault passphrase, and the server treats a row with a bad seal as if it did not exist.
 */
import { and, eq } from 'drizzle-orm'
import { db, schema } from '../db'
import type { User } from '../db/schema'
import { checkSeal, rowSeal } from './crypto'

type UserSealed = Pick<User, 'id' | 'email' | 'passwordHash' | 'role' | 'isOwner' | 'status' | 'mfaEnabled' | 'mfaSecret' | 'lockedPinHash' | 'googleSub'>
const userValues = (u: UserSealed) => [u.id, u.email, u.passwordHash, u.role, u.isOwner, u.status, u.mfaEnabled, u.mfaSecret, u.lockedPinHash, u.googleSub]

export const sealUser = (u: UserSealed) => rowSeal('user', userValues(u))
export const userSealOk = (u: UserSealed & { integrity: string | null }) => checkSeal(u.integrity, 'user', userValues(u))

export class IntegrityError extends Error {
  constructor(what: string) { super(`Integrity check failed for ${what}: the database was changed outside PhotoX`) }
}

let onViolation: (what: string, id: string) => void = (what, id) => console.error(`[integrity] ${what} ${id} has a bad seal; ignoring it`)
export const setViolationHandler = (fn: typeof onViolation) => { onViolation = fn }
export const reportViolation = (what: string, id: string) => onViolation(what, id)

/** The user if its seal is good; otherwise reports the tampering and returns null (as if it did not exist). */
export function trustUser<U extends UserSealed & { integrity: string | null }>(u: U | undefined | null): U | null {
  if (!u) return null
  if (userSealOk(u)) return u
  reportViolation('user', u.id)
  return null
}

type UserPatch = Partial<Omit<typeof schema.users.$inferInsert, 'id' | 'integrity'>>

/** Update a user and re-seal it. Refuses to touch a row whose current seal is wrong (so tampering is never blessed). */
export async function updateUser(id: string, patch: UserPatch): Promise<User> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const [cur] = await db.select().from(schema.users).where(eq(schema.users.id, id)).limit(1)
    if (!cur) throw new Error('User not found')
    if (!userSealOk(cur)) { reportViolation('user', id); throw new IntegrityError('this account') }
    const next = { ...cur, ...patch }
    const [u] = await db.update(schema.users).set({ ...patch, integrity: sealUser(next) })
      .where(and(eq(schema.users.id, id), eq(schema.users.integrity, cur.integrity!))).returning()
    if (u) return u
    // Someone else updated the row at the same moment: read it again and retry.
  }
  throw new Error('Could not update the account (busy); try again')
}

/** Insert a user and seal it. */
export async function insertUser(values: typeof schema.users.$inferInsert): Promise<User> {
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(schema.users).values({ ...values, integrity: null }).returning()
    const [s] = await tx.update(schema.users).set({ integrity: sealUser(u!) }).where(eq(schema.users.id, u!.id)).returning()
    return s!
  })
}

/** Seal every user row as it is now. Only run once, when the vault is first created. */
export async function sealAllUsers() {
  const all = await db.select().from(schema.users)
  for (const u of all) await db.update(schema.users).set({ integrity: sealUser(u) }).where(eq(schema.users.id, u.id))
  return all.length
}

export const sessionSeal = (s: { id: string; userId: string; tokenHash: string }) => rowSeal('session', [s.id, s.userId, s.tokenHash])
export const sessionSealOk = (s: { id: string; userId: string; tokenHash: string; seal: string | null }) => checkSeal(s.seal, 'session', [s.id, s.userId, s.tokenHash])
export const apiKeySeal = (k: { id: string; userId: string; keyHash: string }) => rowSeal('apikey', [k.id, k.userId, k.keyHash])
export const apiKeySealOk = (k: { id: string; userId: string; keyHash: string; seal: string | null }) => checkSeal(k.seal, 'apikey', [k.id, k.userId, k.keyHash])
/** A planted passkey row would be a way in, so the credential and its public key are sealed too. */
export const passkeySeal = (k: { id: string; userId: string; credentialId: string; publicKey: string }) => rowSeal('passkey', [k.id, k.userId, k.credentialId, k.publicKey])
export const passkeySealOk = (k: { id: string; userId: string; credentialId: string; publicKey: string; seal: string | null }) =>
  checkSeal(k.seal, 'passkey', [k.id, k.userId, k.credentialId, k.publicKey])
export const inviteSeal = (i: { id: string; tokenHash: string; role: string; email: string | null }) => rowSeal('invite', [i.id, i.tokenHash, i.role, i.email])
export const inviteSealOk = (i: { id: string; tokenHash: string; role: string; email: string | null; seal: string | null }) => checkSeal(i.seal, 'invite', [i.id, i.tokenHash, i.role, i.email])
/** Covers who owns the link, what it shows, its password and its expiry (so none can be loosened in the database). */
type LinkSealed = { id: string; ownerId: string; tokenHash: string; albumId: string | null; type: string; passwordHash: string | null; expiresAt: Date | null }
const linkValues = (l: LinkSealed) => [l.id, l.ownerId, l.tokenHash, l.albumId, l.type, l.passwordHash, l.expiresAt ? l.expiresAt.getTime() : null]
export const linkSeal = (l: LinkSealed) => rowSeal('link', linkValues(l))
export const linkSealOk = (l: LinkSealed & { seal: string | null }) => checkSeal(l.seal, 'link', linkValues(l))
