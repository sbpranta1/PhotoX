import { createRoute, z } from '@hono/zod-openapi'
import { and, eq } from 'drizzle-orm'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { randomUUID } from 'node:crypto'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { db, schema } from '../db'
import type { Passkey } from '../db/schema'
import { audit } from '../lib/audit'
import { createSession, currentUser, publicUser, requireUser } from '../lib/auth'
import { clientIp, isHttps, requestOrigin, type Ctx } from '../lib/context'
import { randomToken, signTicket } from '../lib/crypto'
import { fail, notFound } from '../lib/errors'
import { passkeySeal, passkeySealOk, reportViolation, trustUser } from '../lib/integrity'
import { hit } from '../lib/ratelimit'
import { REAUTH_DESCRIPTION, ReauthBody, requireRecentAuth, userPasskeys } from '../lib/reauth'
import { router } from '../lib/router'
import { getSettings } from '../lib/settings'
import { ChallengeStore, passkeyDeviceName, rpConfig, type ChallengeKind } from '../lib/webauthn'
import { body, errors, IdParam, json, OkSchema, secured, UserSchema } from './schemas'

export const passkeyRoutes = router()
passkeyRoutes.use('/passkeys', requireUser)
passkeyRoutes.use('/passkeys/:id', requireUser)
passkeyRoutes.use('/passkeys/register/*', requireUser)
passkeyRoutes.use('/passkeys/reauth/*', requireUser)

const tags = ['Passkeys']

/** Short-lived, single-use, bound to the browser that asked for them. */
const challenges = new ChallengeStore()

/** Ties a sign-in ceremony to the browser that started it (there is no session yet). */
const PK_COOKIE = 'photox_passkey'

const PasskeySchema = z.object({
  id: z.string().uuid(),
  deviceName: z.string(),
  backedUp: z.boolean().openapi({ description: 'The provider syncs this passkey to the user other devices (iCloud Keychain, Google Password Manager)' }),
  transports: z.array(z.string()),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
}).openapi('Passkey')

const dto = (p: Passkey) => ({
  id: p.id, deviceName: p.deviceName, backedUp: p.backedUp,
  transports: p.transports ? p.transports.split(',').filter(Boolean) : [],
  createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
})

const OptionsSchema = z.any().openapi('PasskeyOptions', {
  description: 'Pass straight to @simplewebauthn/browser (PublicKeyCredentialCreationOptionsJSON / PublicKeyCredentialRequestOptionsJSON)',
})
const CeremonySchema = z.object({ response: z.any().openapi({ description: 'What startRegistration()/startAuthentication() returned' }) })

/** RP ID and allowed origins, or a clear error telling the admin to set the external URL. */
async function rp(c: Ctx) {
  const { server } = await getSettings()
  const cfg = rpConfig(server.externalUrl, requestOrigin(c))
  if (!cfg) fail(400, 'EXTERNAL_URL_REQUIRED', 'Set the external address of this server in Settings before using passkeys')
  return cfg!
}

/** Which browser a challenge belongs to: the session for a signed-in ceremony, a cookie otherwise. */
function bindOf(c: Ctx, kind: ChallengeKind): string {
  if (kind === 'login') {
    let nonce = getCookie(c, PK_COOKIE)
    if (!nonce) {
      nonce = randomToken(16)
      setCookie(c, PK_COOKIE, nonce, { httpOnly: true, sameSite: 'Lax', secure: isHttps(c), path: '/api/passkeys', maxAge: 300 })
    }
    return nonce
  }
  const sid = c.get('sessionId')
  if (!sid) fail(403, 'SESSION_REQUIRED', 'Open this page in the app or browser you are signed in with')
  return sid!
}

const allowList = (rows: Passkey[]) => rows.map((p) => ({ id: p.credentialId, transports: p.transports ? p.transports.split(',').filter(Boolean) : undefined }))

// ---------- Re-authentication (same bar as the other sensitive settings) ----------

passkeyRoutes.openapi(createRoute({
  method: 'post', path: '/passkeys/reauth/options', tags, security: secured, summary: 'Start proving your identity with a passkey you already have',
  responses: { 200: json(OptionsSchema), ...errors },
}), async (c) => {
  const u = currentUser(c)
  const rows = await userPasskeys(u.id)
  if (!rows.length) fail(400, 'NO_PASSKEYS', 'You have no passkeys yet')
  const cfg = await rp(c)
  const options = await generateAuthenticationOptions({ rpID: cfg.rpID, allowCredentials: allowList(rows), userVerification: 'required' })
  challenges.put(options.challenge, 'reauth', bindOf(c, 'reauth'), u.id)
  return c.json(options, 200)
})

const ReauthTicketSchema = z.object({ ticket: z.string(), expiresInSec: z.number() }).openapi('PasskeyReauthTicket')

passkeyRoutes.openapi(createRoute({
  method: 'post', path: '/passkeys/reauth/verify', tags, security: secured, summary: 'Finish proving your identity with a passkey',
  request: { body: body(CeremonySchema.openapi('PasskeyReauthRequest')) }, responses: { 200: json(ReauthTicketSchema), ...errors },
}), async (c) => {
  const u = currentUser(c)
  const { passkey } = await assertPasskey(c, c.req.valid('json').response as AuthenticationResponseJSON, 'reauth', u.id)
  await audit(c, 'passkey.reauth', { targetType: 'passkey', targetId: passkey.id })
  return c.json({ ticket: signTicket({ uid: u.id, purpose: 'passkey-reauth', jti: randomToken(12) }, 300), expiresInSec: 300 }, 200)
})

// ---------- Registration ----------

passkeyRoutes.openapi(createRoute({
  method: 'post', path: '/passkeys/register/options', tags, security: secured, summary: 'Start adding a passkey',
  description: REAUTH_DESCRIPTION,
  request: { body: body(ReauthBody.openapi('PasskeyRegisterOptionsRequest')) },
  responses: { 200: json(OptionsSchema), ...errors, 429: json(z.any(), 'Rate limited') },
}), async (c) => {
  const u = currentUser(c)
  await requireRecentAuth(c, u, c.req.valid('json'))
  const cfg = await rp(c)
  const { server } = await getSettings()
  const options = await generateRegistrationOptions({
    rpName: server.name || 'PhotoX',
    rpID: cfg.rpID,
    userName: u.email,
    userDisplayName: u.name,
    userID: new TextEncoder().encode(u.id),
    attestationType: 'none',
    excludeCredentials: allowList(await userPasskeys(u.id)),
    // Discoverable so the browser can offer the account without an email, and user verification
    // (device PIN, fingerprint, Face ID) so one passkey counts as both factors.
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
  })
  challenges.put(options.challenge, 'register', bindOf(c, 'register'), u.id)
  return c.json(options, 200)
})

passkeyRoutes.openapi(createRoute({
  method: 'post', path: '/passkeys/register/verify', tags, security: secured, summary: 'Finish adding a passkey',
  request: { body: body(CeremonySchema.extend({ deviceName: z.string().trim().max(60).optional() }).openapi('PasskeyRegisterRequest')) },
  responses: { 201: json(PasskeySchema), ...errors },
}), async (c) => {
  const u = currentUser(c)
  const b = c.req.valid('json')
  const response = b.response as RegistrationResponseJSON
  if (!response?.id || !response.response?.clientDataJSON) fail(400, 'PASSKEY_INVALID', 'Incomplete passkey response')
  const challenge = challengeOf(response.response.clientDataJSON)
  const taken = challenge ? challenges.take(challenge, 'register', bindOf(c, 'register')) : null
  if (!taken || taken.userId !== u.id) fail(400, 'CHALLENGE_INVALID', 'That took too long. Start again.')
  const cfg = await rp(c)
  let verified: Awaited<ReturnType<typeof verifyRegistrationResponse>>
  try {
    verified = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: cfg.origins, expectedRPID: cfg.rpID, requireUserVerification: true,
    })
  } catch (e: any) {
    fail(400, 'PASSKEY_INVALID', e?.message ?? 'That passkey could not be verified')
  }
  if (!verified!.verified) fail(400, 'PASSKEY_INVALID', 'That passkey could not be verified')
  const info = verified!.registrationInfo!
  const transports = (response.response.transports ?? []).filter(Boolean)
  const id = randomUUID()
  const credentialId = info.credential.id
  const publicKey = Buffer.from(info.credential.publicKey).toString('base64url')
  const [row] = await db.insert(schema.passkeys).values({
    id, userId: u.id, credentialId, publicKey, counter: info.credential.counter,
    transports: transports.join(',') || null,
    deviceName: b.deviceName?.trim() || passkeyDeviceName(c.req.header('user-agent'), transports),
    backedUp: info.credentialBackedUp,
    seal: passkeySeal({ id, userId: u.id, credentialId, publicKey }),
  }).returning()
  await audit(c, 'passkey.added', { targetType: 'passkey', targetId: row!.id })
  return c.json(dto(row!), 201)
})

// ---------- List / rename / delete ----------

passkeyRoutes.openapi(createRoute({
  method: 'get', path: '/passkeys', tags, security: secured, summary: 'My passkeys', responses: { 200: json(z.array(PasskeySchema)), ...errors },
}), async (c) => c.json((await userPasskeys(currentUser(c).id)).map(dto), 200))

passkeyRoutes.openapi(createRoute({
  method: 'patch', path: '/passkeys/{id}', tags, security: secured, summary: 'Rename a passkey',
  request: { params: IdParam, body: body(z.object({ deviceName: z.string().trim().min(1).max(60) }).openapi('RenamePasskeyRequest')) },
  responses: { 200: json(PasskeySchema), ...errors },
}), async (c) => {
  const [row] = await db.update(schema.passkeys).set({ deviceName: c.req.valid('json').deviceName })
    .where(and(eq(schema.passkeys.id, c.req.valid('param').id), eq(schema.passkeys.userId, currentUser(c).id))).returning()
  if (!row) notFound('Passkey')
  return c.json(dto(row!), 200)
})

passkeyRoutes.openapi(createRoute({
  method: 'delete', path: '/passkeys/{id}', tags, security: secured, summary: 'Remove a passkey',
  request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const r = await db.delete(schema.passkeys)
    .where(and(eq(schema.passkeys.id, c.req.valid('param').id), eq(schema.passkeys.userId, currentUser(c).id))).returning()
  if (!r.length) notFound('Passkey')
  await audit(c, 'passkey.removed', { targetType: 'passkey', targetId: r[0]!.id })
  return c.json({ ok: true }, 200)
})

// ---------- Sign in with a passkey ----------

const LoginOptionsBody = z.object({
  email: z.string().trim().toLowerCase().max(254).optional().openapi({ description: 'Ignored: accepted only so older clients keep working. Passkeys are discoverable, so the browser picks the account itself' }),
}).openapi('PasskeyLoginOptionsRequest')

passkeyRoutes.openapi(createRoute({
  method: 'post', path: '/passkeys/login/options', tags, summary: 'Start signing in with a passkey',
  request: { body: body(LoginOptionsBody) }, responses: { 200: json(OptionsSchema), ...errors, 429: json(z.any(), 'Rate limited') },
}), async (c) => {
  const ip = clientIp(c) ?? 'unknown'
  if (!hit(`passkey:options:${ip}`, 60, 15 * 60_000).ok) fail(429, 'RATE_LIMITED', 'Too many attempts. Try again later.')
  const cfg = await rp(c)
  // The email is still accepted so older clients do not 400, but it is never looked up: a reply that
  // depended on it would say whether an account exists and hand out that account's credential IDs.
  // Passkeys here are discoverable (residentKey is required at registration), so the browser picks
  // the account itself and every caller gets the same answer.
  const options = await generateAuthenticationOptions({ rpID: cfg.rpID, userVerification: 'required' })
  challenges.put(options.challenge, 'login', bindOf(c, 'login'))
  return c.json(options, 200)
})

const PasskeyLoginBody = CeremonySchema.extend({ deviceName: z.string().max(100).optional() }).openapi('PasskeyLoginRequest')
const PasskeyLoginResponse = z.object({ token: z.string(), user: UserSchema }).openapi('PasskeyLoginResponse')

passkeyRoutes.openapi(createRoute({
  method: 'post', path: '/passkeys/login/verify', tags, summary: 'Finish signing in with a passkey',
  description: 'A passkey needs the device unlock (PIN, fingerprint, Face ID), so it counts as both factors: no authenticator code is asked for afterwards.',
  request: { body: body(PasskeyLoginBody) }, responses: { 200: json(PasskeyLoginResponse), ...errors, 429: json(z.any(), 'Rate limited') },
}), async (c) => {
  const b = c.req.valid('json')
  const ip = clientIp(c) ?? 'unknown'
  if (!hit(`passkey:login:${ip}`, 30, 15 * 60_000).ok) fail(429, 'RATE_LIMITED', 'Too many attempts. Try again later.')
  const { user } = await assertPasskey(c, b.response as AuthenticationResponseJSON, 'login')
  if (user.status !== 'active') fail(403, 'ACCOUNT_DISABLED', 'This account is disabled')
  deleteCookie(c, PK_COOKIE, { path: '/api/passkeys' })
  const token = await createSession(c, user, b.deviceName)
  await audit(c, 'auth.login', { userId: user.id, details: { passkey: true, mfa: true } })
  return c.json({ token, user: publicUser(user) }, 200)
})

// ---------- Shared assertion checking ----------

/** The challenge the authenticator actually signed, from clientDataJSON (base64url). */
function challengeOf(clientDataJSON: string): string {
  try {
    const data = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as { challenge?: string }
    return typeof data.challenge === 'string' ? data.challenge : ''
  } catch {
    return ''
  }
}

/**
 * Verifies an authentication ceremony: the challenge must be one we handed this browser moments
 * ago, the credential must be a sealed row, and the device must have verified the user.
 */
async function assertPasskey(c: Ctx, response: AuthenticationResponseJSON, kind: 'login' | 'reauth', expectUserId?: string) {
  const invalid = (msg = 'That passkey could not be verified') => fail(401, 'PASSKEY_INVALID', msg)
  if (!response?.id || !response.response?.clientDataJSON) invalid('Incomplete passkey response')
  const challenge = challengeOf(response.response.clientDataJSON)
  const taken = challenge ? challenges.take(challenge, kind, bindOf(c, kind)) : null
  if (!taken) invalid('That took too long. Start again.')
  const [found] = await db.select().from(schema.passkeys).where(eq(schema.passkeys.credentialId, response.id)).limit(1)
  if (!found) invalid('That passkey is not registered here')
  if (!passkeySealOk(found!)) { reportViolation('passkey', found!.id); invalid() }
  if (expectUserId && found!.userId !== expectUserId) invalid('That passkey belongs to another account')
  if (taken!.userId && taken!.userId !== found!.userId) invalid('That passkey belongs to another account')
  const [foundUser] = await db.select().from(schema.users).where(eq(schema.users.id, found!.userId)).limit(1)
  const user = trustUser(foundUser)
  if (!user) invalid()
  const cfg = await rp(c)
  let verified: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
  try {
    verified = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: cfg.origins, expectedRPID: cfg.rpID, requireUserVerification: true,
      credential: {
        id: found!.credentialId,
        publicKey: new Uint8Array(Buffer.from(found!.publicKey, 'base64url')),
        counter: found!.counter,
        transports: (found!.transports?.split(',').filter(Boolean) ?? []) as never,
      },
    })
  } catch (e: any) {
    await audit(c, 'passkey.login.failed', { userId: user!.id, details: { reason: e?.message ?? 'verification failed' } })
    invalid(e?.message ?? 'That passkey could not be verified')
  }
  if (!verified!.verified) {
    await audit(c, 'passkey.login.failed', { userId: user!.id })
    invalid()
  }
  await db.update(schema.passkeys).set({
    counter: verified!.authenticationInfo.newCounter, lastUsedAt: new Date(), backedUp: verified!.authenticationInfo.credentialBackedUp,
  }).where(eq(schema.passkeys.id, found!.id))
  return { passkey: found!, user: user! }
}
