import { randomUUID } from 'node:crypto'
import { and, eq, gt, sql } from 'drizzle-orm'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { db, schema } from '../db'
import type { User } from '../db/schema'
import { randomToken, tokenHash } from './crypto'
import { apiKeySealOk, reportViolation, sessionSeal, sessionSealOk, trustUser } from './integrity'
import { isUnlocked } from './vault'
import { clientIp, isHttps, requestOrigin, type AppEnv, type Ctx } from './context'
import { fail } from './errors'
import { getSettings } from './settings'

export const SESSION_COOKIE = 'photox_session'
export const API_KEY_PREFIX = 'pxk_'

export const hashPassword = (pw: string) => Bun.password.hash(pw, { algorithm: 'argon2id' })
export const verifyPassword = (pw: string, hash: string) => Bun.password.verify(pw, hash).catch(() => false)

export function validatePasswordStrength(pw: string) {
  if (pw.length < 10) fail(400, 'WEAK_PASSWORD', 'Password must be at least 10 characters')
}

export function deviceNameFromUA(ua: string | undefined): string {
  if (!ua) return 'Unknown device'
  if (/PhotoX-App/i.test(ua)) return ua.match(/PhotoX-App\/[^\s]+(?: \(([^)]+)\))?/)?.[1] ?? 'PhotoX app'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown OS'
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  return `${br} on ${os}`
}

export async function createSession(c: Ctx, user: User, deviceName?: string): Promise<string> {
  const token = randomToken(32)
  const { auth } = await getSettings()
  const ua = c.req.header('user-agent')
  const id = randomUUID(), th = tokenHash(token)
  await db.insert(schema.sessions).values({
    id,
    userId: user.id,
    tokenHash: th,
    seal: sessionSeal({ id, userId: user.id, tokenHash: th }),
    deviceName: deviceName || deviceNameFromUA(ua),
    userAgent: ua?.slice(0, 500),
    ip: clientIp(c),
    expiresAt: new Date(Date.now() + auth.sessionDays * 86400_000),
  })
  await db.update(schema.users).set({ lastLoginAt: new Date() }).where(eq(schema.users.id, user.id))
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'Lax', secure: isHttps(c), path: '/', maxAge: auth.sessionDays * 86400,
  })
  return token
}

export function clearSessionCookie(c: Ctx) {
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Resolves the caller (session cookie, Bearer token or API key). Never rejects by itself. */
export const authenticate = createMiddleware<AppEnv>(async (c, next) => {
  c.set('user', null)
  c.set('sessionId', null)
  c.set('authKind', null)
  c.set('lockedUntil', null)
  // Sealed: nobody is signed in (tokens can't even be checked without the vault keys).
  if (!isUnlocked()) return next()

  const authz = c.req.header('authorization')
  const bearer = authz?.toLowerCase().startsWith('bearer ') ? authz.slice(7).trim() : undefined
  const apiKey = c.req.header('x-api-key') ?? (bearer?.startsWith(API_KEY_PREFIX) ? bearer : undefined)
  const cookieToken = getCookie(c, SESSION_COOKIE)
  const sessionToken = bearer && !bearer.startsWith(API_KEY_PREFIX) ? bearer : cookieToken

  if (apiKey) {
    const [row] = await db.select({ key: schema.apiKeys, user: schema.users }).from(schema.apiKeys)
      .innerJoin(schema.users, eq(schema.users.id, schema.apiKeys.userId))
      .where(eq(schema.apiKeys.keyHash, tokenHash(apiKey))).limit(1)
    if (row && !apiKeySealOk(row.key)) reportViolation('apikey', row.key.id)
    else if (row && trustUser(row.user) && row.user.status === 'active') {
      c.set('user', row.user)
      c.set('authKind', 'apikey')
      if (!row.key.lastUsedAt || Date.now() - row.key.lastUsedAt.getTime() > 300_000)
        await db.update(schema.apiKeys).set({ lastUsedAt: new Date() }).where(eq(schema.apiKeys.id, row.key.id))
    }
  } else if (sessionToken) {
    const [row] = await db.select({ session: schema.sessions, user: schema.users }).from(schema.sessions)
      .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
      .where(and(eq(schema.sessions.tokenHash, tokenHash(sessionToken)), gt(schema.sessions.expiresAt, new Date()))).limit(1)
    if (row && !sessionSealOk(row.session)) reportViolation('session', row.session.id)
    else if (row && trustUser(row.user) && row.user.status === 'active') {
      // CSRF defence for cookie auth: mutating requests must come from our own origin.
      if (!bearer && !SAFE_METHODS.has(c.req.method)) {
        const origin = c.req.header('origin') ?? c.req.header('referer')
        if (origin && new URL(origin).host !== new URL(requestOrigin(c)).host) fail(403, 'CSRF', 'Cross-origin request blocked')
      }
      c.set('user', row.user)
      c.set('sessionId', row.session.id)
      c.set('authKind', 'session')
      c.set('lockedUntil', row.session.lockedUntil)
      if (Date.now() - row.session.lastSeenAt.getTime() > 300_000) {
        const { auth } = await getSettings()
        await db.update(schema.sessions).set({
          lastSeenAt: new Date(), ip: clientIp(c), expiresAt: new Date(Date.now() + auth.sessionDays * 86400_000),
        }).where(eq(schema.sessions.id, row.session.id))
      }
    }
  }
  await next()
})

// Routes a user may still call while forced to set up MFA or change their password.
const GATE_ALLOW = [/^\/api\/users\/me$/, /^\/api\/users\/me\/password$/, /^\/api\/users\/me\/mfa/, /^\/api\/auth\/logout$/, /^\/api\/server\//]

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const user = c.get('user')
  if (!user) fail(401, 'UNAUTHENTICATED', 'Sign in required')
  const path = new URL(c.req.url).pathname
  if (!GATE_ALLOW.some((r) => r.test(path))) {
    if (user!.mustChangePassword) fail(403, 'PASSWORD_CHANGE_REQUIRED', 'You must change your password first')
    const { auth } = await getSettings()
    if (auth.mfaRequired && !user!.mfaEnabled) fail(403, 'MFA_SETUP_REQUIRED', 'Two-factor authentication must be set up first')
  }
  await next()
})

export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('user')?.role !== 'admin') fail(403, 'FORBIDDEN', 'Admin access required')
  await next()
})

export const currentUser = (c: Ctx): User => c.get('user')!

export function publicUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    isOwner: u.isOwner,
    status: u.status,
    quotaBytes: u.quotaBytes,
    mfaEnabled: u.mfaEnabled,
    hasPassword: !!u.passwordHash,
    googleLinked: !!u.googleSub,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt.toISOString(),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  }
}

export async function countUsers(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.users)
  return r.n
}
