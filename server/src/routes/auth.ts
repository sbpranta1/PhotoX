import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { router } from '../lib/router'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { config } from '../config'
import { db, schema } from '../db'
import type { User } from '../db/schema'
import { APP_SCHEMES, claimAppCode, PKCE, s256, type AppScheme } from '../lib/appauth'
import { audit } from '../lib/audit'
import {
  clearSessionCookie, countUsers, createSession, hashPassword, publicUser, validatePasswordStrength, verifyPassword,
} from '../lib/auth'
import { clientIp, isHttps, requestOrigin, type AppEnv, type Ctx } from '../lib/context'
import { randomToken, signTicket, tokenHash, verifyTicket } from '../lib/crypto'
import { insertUser, inviteSealOk, reportViolation, trustUser, updateUser } from '../lib/integrity'
import { isUnlocked, state as vaultState } from '../lib/vault'
import { fail } from '../lib/errors'
import { verifySecondFactor } from '../lib/mfa'
import { hit, reset } from '../lib/ratelimit'
import { getSettings } from '../lib/settings'
import { body, errors, json, OkSchema, SessionResponse, UserSchema } from './schemas'

export const authRoutes = router()

/**
 * What every visitor may know: enough to draw the sign-in screen and for an app to recognise a
 * PhotoX server. Everything else is this server's configuration, so it is only filled in for a
 * signed-in client (the optional fields below).
 */
const ServerInfo = z.object({
  product: z.literal('photox').openapi({ description: 'How a client recognises a PhotoX server' }),
  setupRequired: z.boolean().openapi({ description: 'True until the first (owner) account is created' }),
  vaultState: z.enum(['uninitialized', 'sealed', 'unlocked']).openapi({ description: 'Anything but unlocked: show the vault page; every other call answers 503 VAULT_SEALED' }),
  registrationEnabled: z.boolean(),
  passwordLoginEnabled: z.boolean(),
  googleEnabled: z.boolean(),
  name: z.string().optional().openapi({ description: 'Signed in only; the sign-in screen says PhotoX' }),
  version: z.string().optional().openapi({ description: 'Signed in only' }),
  mapEnabled: z.boolean().optional().openapi({ description: 'Signed in only' }),
  mapProvider: z.enum(['osm', 'google']).optional().openapi({ description: 'Signed in only; the full map setup comes from /map/config' }),
  mapTileUrl: z.string().optional().openapi({ description: 'Signed in only' }),
  mapAttribution: z.string().optional().openapi({ description: 'Signed in only' }),
  publicLinksEnabled: z.boolean().optional().openapi({ description: 'Signed in only' }),
  duoEnabled: z.boolean().optional().openapi({ description: 'Signed in only' }),
  mfaRequired: z.boolean().optional().openapi({ description: 'Signed in only' }),
  trashRetentionDays: z.number().optional().openapi({ description: 'Signed in only' }),
}).openapi('ServerInfo')

authRoutes.openapi(createRoute({
  method: 'get', path: '/server/info', tags: ['Server'],
  summary: 'Server information (the sign-in essentials for anyone, the configuration once signed in)',
  responses: { 200: json(ServerInfo) },
}), async (c) => {
  const signedIn = !!c.get('user')
  if (!isUnlocked()) {
    // Settings are encrypted: only say that the server is locked.
    return c.json({
      product: 'photox' as const, setupRequired: false, vaultState: vaultState(),
      registrationEnabled: false, passwordLoginEnabled: true, googleEnabled: false,
    }, 200)
  }
  const s = await getSettings()
  const base = {
    product: 'photox' as const,
    vaultState: vaultState(),
    setupRequired: (await countUsers()) === 0,
    registrationEnabled: s.registration.enabled,
    passwordLoginEnabled: s.auth.passwordLoginEnabled,
    googleEnabled: s.auth.google.enabled && !!s.auth.google.clientId,
  }
  if (!signedIn) return c.json(base, 200)
  return c.json({
    ...base,
    name: s.server.name, version: config.version, mfaRequired: s.auth.mfaRequired,
    trashRetentionDays: s.library.trashRetentionDays,
    mapEnabled: s.map.enabled, mapProvider: s.map.provider, mapTileUrl: s.map.tileUrl, mapAttribution: s.map.attribution,
    publicLinksEnabled: s.sharing.publicLinksEnabled, duoEnabled: s.sharing.duoEnabled,
  }, 200)
})

authRoutes.openapi(createRoute({ method: 'get', path: '/server/ping', tags: ['Server'], summary: 'Health check', responses: { 200: json(OkSchema) } }), (c) => c.json({ ok: true }, 200))

const email = z.string().trim().toLowerCase().email().max(254)
const password = z.string().min(1).max(256)

const SetupBody = z.object({ name: z.string().trim().min(1).max(100), email, password }).openapi('SetupRequest')

authRoutes.openapi(createRoute({
  method: 'post', path: '/auth/setup', tags: ['Auth'], summary: 'Create the owner/admin account (only when no users exist)',
  request: { body: body(SetupBody) }, responses: { 201: json(SessionResponse), ...errors, 409: json(z.any(), 'Already set up') },
}), async (c) => {
  const b = c.req.valid('json')
  if ((await countUsers()) > 0) fail(409, 'ALREADY_SETUP', 'Server is already set up')
  validatePasswordStrength(b.password)
  const user = await insertUser({
    email: b.email, name: b.name, passwordHash: await hashPassword(b.password), role: 'admin', isOwner: true,
  })
  await audit(c, 'auth.setup', { userId: user.id })
  const token = await createSession(c, user)
  return c.json({ token, user: publicUser(user) }, 201)
})

const LoginBody = z.object({ email, password, deviceName: z.string().max(100).optional() }).openapi('LoginRequest')
const LoginResponse = z.object({
  mfaRequired: z.boolean(),
  mfaTicket: z.string().optional().openapi({ description: 'Pass to /auth/mfa with a TOTP or recovery code' }),
  token: z.string().optional(),
  user: UserSchema.optional(),
}).openapi('LoginResponse')

function loginLimit(c: Ctx, key: string) {
  const ip = clientIp(c) ?? 'unknown'
  const a = hit(`login:ip:${ip}`, 30, 15 * 60_000), b = hit(`login:${key}`, 10, 15 * 60_000)
  if (!a.ok || !b.ok) fail(429, 'RATE_LIMITED', `Too many attempts. Try again in ${Math.max(a.retryAfterSec, b.retryAfterSec)}s`)
}

async function finishLogin(c: Ctx, user: User, deviceName?: string) {
  if (user.mfaEnabled) {
    return { mfaRequired: true, mfaTicket: signTicket({ uid: user.id, purpose: 'mfa', device: deviceName }, 300) }
  }
  const token = await createSession(c, user, deviceName)
  await audit(c, 'auth.login', { userId: user.id })
  return { mfaRequired: false, token, user: publicUser(user) }
}

authRoutes.openapi(createRoute({
  method: 'post', path: '/auth/login', tags: ['Auth'], summary: 'Sign in with email and password',
  request: { body: body(LoginBody) }, responses: { 200: json(LoginResponse), ...errors, 429: json(z.any(), 'Rate limited') },
}), async (c) => {
  const b = c.req.valid('json')
  loginLimit(c, b.email)
  const [found] = await db.select().from(schema.users).where(eq(schema.users.email, b.email)).limit(1)
  const user = trustUser(found)
  const ok = user?.passwordHash ? await verifyPassword(b.password, user.passwordHash) : (await hashPassword('timing'), false)
  if (!user || !ok) {
    await audit(c, 'auth.login.failed', { userId: user?.id ?? null, details: { email: b.email } })
    fail(401, 'INVALID_CREDENTIALS', 'Wrong email or password')
  }
  if (user.status !== 'active') fail(403, 'ACCOUNT_DISABLED', 'This account is disabled')
  const s = await getSettings()
  if (!s.auth.passwordLoginEnabled && user.role !== 'admin') fail(403, 'PASSWORD_LOGIN_DISABLED', 'Password sign-in is disabled. Use Google.')
  reset(`login:${b.email}`)
  return c.json(await finishLogin(c, user, b.deviceName), 200)
})

const MfaBody = z.object({ ticket: z.string(), code: z.string().min(6).max(20) }).openapi('MfaLoginRequest')

authRoutes.openapi(createRoute({
  method: 'post', path: '/auth/mfa', tags: ['Auth'], summary: 'Complete sign-in with a TOTP or recovery code',
  request: { body: body(MfaBody) }, responses: { 200: json(SessionResponse), ...errors },
}), async (c) => {
  const b = c.req.valid('json')
  const t = verifyTicket<{ uid: string; purpose: string; device?: string }>(b.ticket)
  if (!t || t.purpose !== 'mfa') fail(401, 'MFA_TICKET_INVALID', 'Sign-in expired, please start again')
  loginLimit(c, `mfa:${t!.uid}`)
  const [found] = await db.select().from(schema.users).where(eq(schema.users.id, t!.uid))
  const user = trustUser(found)
  if (!user || user.status !== 'active') fail(401, 'MFA_TICKET_INVALID', 'Sign-in expired, please start again')
  if (!(await verifySecondFactor(user, b.code))) {
    await audit(c, 'auth.mfa.failed', { userId: user.id })
    fail(401, 'INVALID_CODE', 'Invalid verification code')
  }
  reset(`login:mfa:${user.id}`)
  const token = await createSession(c, user, t!.device)
  await audit(c, 'auth.login', { userId: user.id, details: { mfa: true } })
  return c.json({ token, user: publicUser(user) }, 200)
})

authRoutes.openapi(createRoute({ method: 'post', path: '/auth/logout', tags: ['Auth'], summary: 'Sign out this session', responses: { 200: json(OkSchema) } }), async (c) => {
  const sid = c.get('sessionId')
  if (sid) await db.delete(schema.sessions).where(eq(schema.sessions.id, sid))
  clearSessionCookie(c)
  return c.json({ ok: true }, 200)
})

// ---------- Invites & registration ----------

async function findInvite(token: string) {
  const [inv] = await db.select().from(schema.invites)
    .where(and(eq(schema.invites.tokenHash, tokenHash(token)), isNull(schema.invites.usedAt), gt(schema.invites.expiresAt, new Date()))).limit(1)
  if (inv && !inviteSealOk(inv)) { reportViolation('invite', inv.id); return null }
  return inv ?? null
}

const InviteInfo = z.object({ valid: z.boolean(), email: z.string().nullable(), expiresAt: z.string().nullable() }).openapi('InviteInfo')

authRoutes.openapi(createRoute({
  method: 'get', path: '/auth/invites/{token}', tags: ['Auth'], summary: 'Check an invite link',
  request: { params: z.object({ token: z.string() }) }, responses: { 200: json(InviteInfo) },
}), async (c) => {
  const inv = await findInvite(c.req.valid('param').token)
  return c.json({ valid: !!inv, email: inv?.email ?? null, expiresAt: inv?.expiresAt.toISOString() ?? null }, 200)
})

const RegisterBody = z.object({ name: z.string().trim().min(1).max(100), email, password, inviteToken: z.string().optional() }).openapi('RegisterRequest')

async function createUserFromSignup(opts: { email: string; name: string; passwordHash?: string; googleSub?: string; inviteToken?: string }) {
  const s = await getSettings()
  const inv = opts.inviteToken ? await findInvite(opts.inviteToken) : null
  if (opts.inviteToken && !inv) fail(400, 'INVITE_INVALID', 'This invite link is invalid or has expired')
  if (!inv && !s.registration.enabled) fail(403, 'REGISTRATION_DISABLED', 'Sign-up is invite only. Ask the admin for an invite.')
  if (inv?.email && inv.email !== opts.email) fail(400, 'INVITE_EMAIL_MISMATCH', `This invite is for ${inv.email}`)
  const [exists] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, opts.email))
  if (exists) fail(409, 'EMAIL_TAKEN', 'An account with this email already exists')
  const user = await insertUser({
    email: opts.email, name: opts.name, passwordHash: opts.passwordHash, googleSub: opts.googleSub,
    role: inv?.role ?? 'user', quotaBytes: s.registration.defaultQuotaBytes,
  })
  if (inv) await db.update(schema.invites).set({ usedAt: new Date(), usedById: user.id }).where(eq(schema.invites.id, inv.id))
  return { user, invite: inv }
}

authRoutes.openapi(createRoute({
  method: 'post', path: '/auth/register', tags: ['Auth'], summary: 'Create an account with an invite (or open sign-up if enabled)',
  request: { body: body(RegisterBody) }, responses: { 201: json(SessionResponse), ...errors },
}), async (c) => {
  const b = c.req.valid('json')
  const ip = clientIp(c) ?? 'unknown'
  if (!hit(`register:${ip}`, 10, 3600_000).ok) fail(429, 'RATE_LIMITED', 'Too many sign-up attempts')
  validatePasswordStrength(b.password)
  const { user, invite } = await createUserFromSignup({ email: b.email, name: b.name, passwordHash: await hashPassword(b.password), inviteToken: b.inviteToken })
  await audit(c, 'auth.register', { userId: user.id, details: { invite: invite?.id ?? null } })
  const token = await createSession(c, user)
  return c.json({ token, user: publicUser(user) }, 201)
})

// ---------- Google sign-in (OAuth 2.0 / OpenID Connect) ----------

const STATE_COOKIE = 'photox_oauth_state'

/**
 * Native apps sign in with Google through the system browser (Custom Tabs, ASWebAuthenticationSession), so the
 * server keeps using its one Web OAuth client: no Android/iOS clients, SHA-1 fingerprints or client IDs inside
 * the app. At the end the browser is sent to `photox://auth?code=...`. Another app could claim that URL scheme,
 * so the code alone is useless: redeeming it needs the PKCE verifier (RFC 7636, S256) that only the app that
 * started the flow knows, and each code works once within two minutes.
 */
type GoogleState = { nonce: string; invite?: string; linkUid?: string; app?: AppScheme; challenge?: string }
type AppCode = { purpose: 'google-app'; uid: string; challenge: string; jti: string; exp: number }

async function googleRedirectUri(c: Ctx) {
  const { server } = await getSettings()
  return `${(server.externalUrl || requestOrigin(c)).replace(/\/$/, '')}/api/auth/google/callback`
}

authRoutes.openapi(createRoute({
  method: 'get', path: '/auth/google/start', tags: ['Auth'], summary: 'Begin Google sign-in (browser redirect)',
  request: { query: z.object({
    invite: z.string().optional(), link: z.enum(['1']).optional(),
    app: z.enum(['photox']).optional().openapi({ description: 'Native app sign-in: finish at photox://auth?code=... instead of the web app' }),
    challenge: z.string().regex(PKCE).optional().openapi({ description: 'With app: BASE64URL(SHA-256(verifier)), the PKCE S256 challenge' }),
  }) },
  responses: { 302: { description: 'Redirect to Google' }, ...errors },
}), async (c) => {
  const s = await getSettings()
  if (!s.auth.google.enabled || !s.auth.google.clientId) fail(400, 'GOOGLE_DISABLED', 'Google sign-in is not enabled')
  const q = c.req.valid('query')
  if (q.app && !q.challenge) fail(400, 'PKCE_REQUIRED', 'App sign-in needs a PKCE challenge')
  if (q.app && q.link) fail(400, 'BAD_REQUEST', 'Link Google from the web app')
  const linkUser = q.link ? c.get('user') : null
  if (q.link && !linkUser) fail(401, 'UNAUTHENTICATED', 'Sign in first to link Google')
  const nonce = randomToken(16)
  const state = signTicket({ nonce, invite: q.invite, linkUid: linkUser?.id, app: q.app, challenge: q.app ? q.challenge : undefined } satisfies GoogleState, 600)
  setCookie(c, STATE_COOKIE, nonce, { httpOnly: true, sameSite: 'Lax', secure: isHttps(c), path: '/api/auth/google', maxAge: 600 })
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: s.auth.google.clientId, redirect_uri: await googleRedirectUri(c), response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account',
  }).toString()
  return c.redirect(url.toString(), 302)
})

authRoutes.openapi(createRoute({
  method: 'get', path: '/auth/google/callback', tags: ['Auth'], summary: 'Google OAuth callback',
  request: { query: z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }) },
  responses: { 302: { description: 'Redirect back to the web app' } },
}), async (c) => {
  const q = c.req.valid('query')
  // Read before anything can fail so errors of an app sign-in go back to the app, not to the web login page.
  // Signature-checked: an unsigned state can never pick the redirect target.
  const state = q.state ? verifyTicket<GoogleState>(q.state) : null
  const app = state?.app && APP_SCHEMES[state.app] ? APP_SCHEMES[state.app] : null
  const back = (params: Record<string, string>) => c.redirect(`${app ?? '/login'}?${new URLSearchParams(params)}`, 302)
  try {
    if (q.error || !q.code || !q.state) return back({ error: q.error === 'access_denied' || !q.error ? 'Google sign-in was cancelled' : q.error })
    const nonce = getCookie(c, STATE_COOKIE)
    deleteCookie(c, STATE_COOKIE, { path: '/api/auth/google' })
    if (!state || state.nonce !== nonce) return back({ error: 'Sign-in session expired, please try again' })

    const s = await getSettings()
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: q.code, client_id: s.auth.google.clientId, client_secret: s.auth.google.clientSecret,
        redirect_uri: await googleRedirectUri(c), grant_type: 'authorization_code',
      }),
    })
    if (!tokenRes.ok) return back({ error: 'Google rejected the sign-in' })
    const tokens = (await tokenRes.json()) as { access_token: string }
    const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tokens.access_token}` } })
    const info = (await infoRes.json()) as { sub: string; email?: string; email_verified?: boolean; name?: string }
    if (!info.sub || !info.email || !info.email_verified) return back({ error: 'Your Google account email is not verified' })
    const gEmail = info.email.toLowerCase()

    if (state.linkUid) {
      const [taken] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.googleSub, info.sub))
      if (taken && taken.id !== state.linkUid) return c.redirect('/settings?error=' + encodeURIComponent('That Google account is linked to another user'), 302)
      await updateUser(state.linkUid, { googleSub: info.sub, updatedAt: new Date() })
      await audit(c, 'auth.google.linked', { userId: state.linkUid })
      return c.redirect('/settings?linked=google', 302)
    }

    let user = trustUser((await db.select().from(schema.users).where(eq(schema.users.googleSub, info.sub)).limit(1))[0])
    if (!user && s.auth.google.autoLinkByEmail) {
      const byEmail = trustUser((await db.select().from(schema.users).where(eq(schema.users.email, gEmail)).limit(1))[0])
      if (byEmail) user = await updateUser(byEmail.id, { googleSub: info.sub })
    }
    if (!user) {
      const created = await createUserFromSignup({ email: gEmail, name: info.name || gEmail.split('@')[0], googleSub: info.sub, inviteToken: state.invite })
      user = created.user
      await audit(c, 'auth.register', { userId: user.id, details: { provider: 'google', invite: created.invite?.id ?? null } })
    }
    if (user.status !== 'active') return back({ error: 'This account is disabled' })
    if (app) {
      // The app trades this for a session (or an MFA ticket) at /auth/google/exchange.
      const code = signTicket({ purpose: 'google-app', uid: user.id, challenge: state.challenge, jti: randomToken(12) }, 120)
      await audit(c, 'auth.google.app_code', { userId: user.id })
      return back({ code })
    }
    if (user.mfaEnabled) return back({ mfaTicket: signTicket({ uid: user.id, purpose: 'mfa' }, 300) })
    await createSession(c, user)
    await audit(c, 'auth.login', { userId: user.id, details: { provider: 'google' } })
    return c.redirect('/', 302)
  } catch (e: any) {
    return back({ error: e?.message ?? 'Google sign-in failed' })
  }
})

const ExchangeBody = z.object({
  code: z.string().min(10).max(2048),
  verifier: z.string().regex(PKCE).openapi({ description: 'The PKCE verifier whose S256 challenge started the sign-in' }),
  deviceName: z.string().max(100).optional(),
}).openapi('GoogleExchangeRequest')

authRoutes.openapi(createRoute({
  method: 'post', path: '/auth/google/exchange', tags: ['Auth'], summary: 'Finish Google sign-in in a native app (one-time code + PKCE verifier)',
  request: { body: body(ExchangeBody) }, responses: { 200: json(LoginResponse), ...errors, 429: json(z.any(), 'Rate limited') },
}), async (c) => {
  const b = c.req.valid('json')
  loginLimit(c, 'google-exchange')
  const t = verifyTicket<AppCode>(b.code)
  const invalid = () => fail(401, 'CODE_INVALID', 'Google sign-in expired, please try again')
  if (!t || t.purpose !== 'google-app' || typeof t.challenge !== 'string' || s256(b.verifier) !== t.challenge) invalid()
  if (!claimAppCode(t!.jti, t!.exp)) invalid()
  const s = await getSettings()
  if (!s.auth.google.enabled) fail(400, 'GOOGLE_DISABLED', 'Google sign-in is not enabled')
  const [found] = await db.select().from(schema.users).where(eq(schema.users.id, t!.uid)).limit(1)
  const user = trustUser(found)
  if (!user) invalid()
  if (user!.status !== 'active') fail(403, 'ACCOUNT_DISABLED', 'This account is disabled')
  return c.json(await finishLogin(c, user!, b.deviceName), 200)
})
