import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { router } from '../lib/router'
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm'
import { updateUser } from '../lib/integrity'
import { db, schema } from '../db'
import { enqueue } from '../jobs/queue'
import { audit } from '../lib/audit'
import {
  API_KEY_PREFIX, currentUser, hashPassword, publicUser, requireUser, validatePasswordStrength, verifyPassword,
} from '../lib/auth'
import type { AppEnv } from '../lib/context'
import { randomUUID } from 'node:crypto'
import { encrypt, randomToken, tokenHash } from '../lib/crypto'
import { apiKeySeal } from '../lib/integrity'
import { fail, notFound } from '../lib/errors'
import { generateRecoveryCodes, newTotpSecret, verifySecondFactor, verifyTotp } from '../lib/mfa'
import { REAUTH_DESCRIPTION, ReauthBody, requireRecentAuth } from '../lib/reauth'
import { getSettings } from '../lib/settings'
import { body, errors, IdParam, json, OkSchema, secured, UserSchema } from './schemas'

export const meRoutes = router()
meRoutes.use('/users/me', requireUser)
meRoutes.use('/users/me/*', requireUser)

const tags = ['Me']

meRoutes.openapi(createRoute({ method: 'get', path: '/users/me', tags, security: secured, summary: 'Current user', responses: { 200: json(UserSchema), ...errors } }),
  (c) => c.json(publicUser(currentUser(c)), 200))

meRoutes.openapi(createRoute({
  method: 'patch', path: '/users/me', tags, security: secured, summary: 'Update profile',
  request: { body: body(z.object({ name: z.string().trim().min(1).max(100) }).openapi('UpdateMeRequest')) },
  responses: { 200: json(UserSchema), ...errors },
}), async (c) => {
  const u = await updateUser(currentUser(c).id, { name: c.req.valid('json').name, updatedAt: new Date() })
  return c.json(publicUser(u), 200)
})

const Usage = z.object({ photos: z.number(), videos: z.number(), bytes: z.number(), quotaBytes: z.number().nullable() }).openapi('Usage')
meRoutes.openapi(createRoute({ method: 'get', path: '/users/me/usage', tags, security: secured, summary: 'Storage used by me', responses: { 200: json(Usage), ...errors } }), async (c) => {
  const u = currentUser(c)
  // The motion half of a Live Photo is not an item of its own, but its bytes are really on disk.
  const [r] = await db.select({
    photos: sql<number>`count(*) filter (where type = 'image' and is_live_motion = false)::int`,
    videos: sql<number>`count(*) filter (where type = 'video' and is_live_motion = false)::int`,
    bytes: sql<number>`coalesce(sum(size_bytes), 0)::float8`,
  }).from(schema.assets).where(eq(schema.assets.ownerId, u.id))
  return c.json({ ...r, quotaBytes: u.quotaBytes }, 200)
})

meRoutes.openapi(createRoute({
  method: 'post', path: '/users/me/password', tags, security: secured, summary: 'Change (or set) my password. Signs out other sessions.',
  request: { body: body(z.object({ currentPassword: z.string().optional(), newPassword: z.string().max(256) }).openapi('ChangePasswordRequest')) },
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const u = currentUser(c)
  const b = c.req.valid('json')
  if (u.passwordHash && !(await verifyPassword(b.currentPassword ?? '', u.passwordHash))) fail(400, 'WRONG_PASSWORD', 'Current password is incorrect')
  validatePasswordStrength(b.newPassword)
  await updateUser(u.id, { passwordHash: await hashPassword(b.newPassword), mustChangePassword: false, updatedAt: new Date() })
  const sid = c.get('sessionId')
  await db.delete(schema.sessions).where(sid ? and(eq(schema.sessions.userId, u.id), ne(schema.sessions.id, sid)) : eq(schema.sessions.userId, u.id))
  await audit(c, 'user.password.changed')
  return c.json({ ok: true }, 200)
})

// ---------- MFA ----------

const MfaSetup = z.object({ secret: z.string(), otpauthUri: z.string(), qrSvg: z.string() }).openapi('MfaSetup')
meRoutes.openapi(createRoute({ method: 'post', path: '/users/me/mfa/setup', tags, security: secured, summary: 'Start authenticator app setup', responses: { 200: json(MfaSetup), ...errors } }), async (c) => {
  const u = currentUser(c)
  if (u.mfaEnabled) fail(400, 'MFA_ALREADY_ENABLED', 'Two-factor authentication is already on')
  const s = await newTotpSecret(u.email)
  await updateUser(u.id, { mfaSecret: encrypt(s.secret) })
  return c.json({ secret: s.secret, otpauthUri: s.uri, qrSvg: s.qrSvg }, 200)
})

const RecoveryCodes = z.object({ recoveryCodes: z.array(z.string()) }).openapi('RecoveryCodes')
meRoutes.openapi(createRoute({
  method: 'post', path: '/users/me/mfa/enable', tags, security: secured, summary: 'Confirm setup with a code from the app',
  request: { body: body(z.object({ code: z.string() }).openapi('MfaCodeRequest')) }, responses: { 200: json(RecoveryCodes), ...errors },
}), async (c) => {
  const u = currentUser(c)
  if (u.mfaEnabled) fail(400, 'MFA_ALREADY_ENABLED', 'Two-factor authentication is already on')
  if (!verifyTotp(u.mfaSecret, c.req.valid('json').code)) fail(400, 'INVALID_CODE', 'That code is not valid. Check your phone clock and try again.')
  await updateUser(u.id, { mfaEnabled: true, updatedAt: new Date() })
  const codes = await generateRecoveryCodes(u.id)
  await audit(c, 'user.mfa.enabled')
  return c.json({ recoveryCodes: codes }, 200)
})

meRoutes.openapi(createRoute({
  method: 'post', path: '/users/me/mfa/disable', tags, security: secured, summary: 'Turn off two-factor authentication',
  request: { body: body(z.object({ code: z.string() })) }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const u = currentUser(c)
  if (!u.mfaEnabled) return c.json({ ok: true }, 200)
  if ((await getSettings()).auth.mfaRequired) fail(400, 'MFA_REQUIRED', 'Your admin requires two-factor authentication')
  if (!(await verifySecondFactor(u, c.req.valid('json').code))) fail(400, 'INVALID_CODE', 'Invalid verification code')
  await updateUser(u.id, { mfaEnabled: false, mfaSecret: null, updatedAt: new Date() })
  await db.delete(schema.recoveryCodes).where(eq(schema.recoveryCodes.userId, u.id))
  await audit(c, 'user.mfa.disabled')
  return c.json({ ok: true }, 200)
})

meRoutes.openapi(createRoute({
  method: 'post', path: '/users/me/mfa/recovery-codes', tags, security: secured, summary: 'Generate new recovery codes',
  request: { body: body(z.object({ code: z.string() })) }, responses: { 200: json(RecoveryCodes), ...errors },
}), async (c) => {
  const u = currentUser(c)
  if (!u.mfaEnabled) fail(400, 'MFA_NOT_ENABLED', 'Two-factor authentication is off')
  if (!verifyTotp(u.mfaSecret, c.req.valid('json').code)) fail(400, 'INVALID_CODE', 'Invalid verification code')
  return c.json({ recoveryCodes: await generateRecoveryCodes(u.id) }, 200)
})

meRoutes.openapi(createRoute({ method: 'post', path: '/users/me/google/unlink', tags, security: secured, summary: 'Unlink Google account', responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const u = currentUser(c)
  if (!u.passwordHash) fail(400, 'NO_PASSWORD', 'Set a password before unlinking Google, or you will be locked out')
  await updateUser(u.id, { googleSub: null })
  await audit(c, 'auth.google.unlinked')
  return c.json({ ok: true }, 200)
})

// ---------- Sessions / devices ----------

const SessionSchema = z.object({
  id: z.string().uuid(), deviceName: z.string().nullable(), ip: z.string().nullable(), createdAt: z.string(), lastSeenAt: z.string(), current: z.boolean(),
}).openapi('Session')

meRoutes.openapi(createRoute({ method: 'get', path: '/users/me/sessions', tags, security: secured, summary: 'Signed-in devices', responses: { 200: json(z.array(SessionSchema)), ...errors } }), async (c) => {
  const list = await db.select().from(schema.sessions).where(eq(schema.sessions.userId, currentUser(c).id)).orderBy(desc(schema.sessions.lastSeenAt))
  return c.json(list.map((s) => ({
    id: s.id, deviceName: s.deviceName, ip: s.ip, createdAt: s.createdAt.toISOString(), lastSeenAt: s.lastSeenAt.toISOString(), current: s.id === c.get('sessionId'),
  })), 200)
})

meRoutes.openapi(createRoute({ method: 'delete', path: '/users/me/sessions/{id}', tags, security: secured, summary: 'Sign out a device', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  await db.delete(schema.sessions).where(and(eq(schema.sessions.id, c.req.valid('param').id), eq(schema.sessions.userId, currentUser(c).id)))
  return c.json({ ok: true }, 200)
})

// ---------- API keys ----------

const ApiKeySchema = z.object({ id: z.string().uuid(), name: z.string(), prefix: z.string(), createdAt: z.string(), lastUsedAt: z.string().nullable() }).openapi('ApiKey')

meRoutes.openapi(createRoute({ method: 'get', path: '/users/me/api-keys', tags, security: secured, summary: 'My API keys', responses: { 200: json(z.array(ApiKeySchema)), ...errors } }), async (c) => {
  const list = await db.select().from(schema.apiKeys).where(eq(schema.apiKeys.userId, currentUser(c).id)).orderBy(desc(schema.apiKeys.createdAt))
  return c.json(list.map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null })), 200)
})

meRoutes.openapi(createRoute({
  method: 'post', path: '/users/me/api-keys', tags, security: secured, summary: 'Create an API key (shown once)',
  request: { body: body(z.object({ name: z.string().trim().min(1).max(100) })) },
  responses: { 201: json(z.object({ key: z.string(), apiKey: ApiKeySchema }).openapi('CreatedApiKey')), ...errors },
}), async (c) => {
  const key = `${API_KEY_PREFIX}${randomToken(30)}`
  const id = randomUUID(), userId = currentUser(c).id, keyHash = tokenHash(key)
  const [k] = await db.insert(schema.apiKeys).values({ id, userId, name: c.req.valid('json').name, prefix: key.slice(0, 12), keyHash, seal: apiKeySeal({ id, userId, keyHash }) }).returning()
  await audit(c, 'user.apikey.created', { targetType: 'apikey', targetId: k.id })
  return c.json({ key, apiKey: { id: k.id, name: k.name, prefix: k.prefix, createdAt: k.createdAt.toISOString(), lastUsedAt: null } }, 201)
})

meRoutes.openapi(createRoute({ method: 'delete', path: '/users/me/api-keys/{id}', tags, security: secured, summary: 'Revoke an API key', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const r = await db.delete(schema.apiKeys).where(and(eq(schema.apiKeys.id, c.req.valid('param').id), eq(schema.apiKeys.userId, currentUser(c).id))).returning()
  if (!r.length) notFound('API key')
  return c.json({ ok: true }, 200)
})

// ---------- Delete account ----------

const DeleteMe = ReauthBody.extend({
  confirm: z.literal('DELETE').openapi({ description: 'Type DELETE, so nobody does this by accident' }),
}).openapi('DeleteAccountRequest')

meRoutes.openapi(createRoute({
  method: 'post', path: '/users/me/delete', tags, security: secured,
  summary: 'Delete my account and everything I uploaded. This cannot be undone.',
  description: `${REAUTH_DESCRIPTION} Every device is signed out straight away; the photos are removed in the background. `
    + 'Albums other people own keep their photos and simply lose you as a member.',
  request: { body: body(DeleteMe) }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const u = currentUser(c)
  // The owner is the server: there is nobody left to hand it to, and deleting the account would leave
  // an installation no one can administer.
  if (u.isOwner) {
    fail(400, 'OWNER_PROTECTED', 'You run this PhotoX server, so this account cannot be deleted. Make someone else the owner first, or uninstall the server.')
  }
  await requireRecentAuth(c, u, c.req.valid('json'), { irreversible: true })
  // Written while the user row is still there, since the audit entry points at it.
  await audit(c, 'me.deleted', { targetType: 'user', targetId: u.id, details: { email: u.email } })
  await updateUser(u.id, { status: 'disabled' })
  await db.delete(schema.apiKeys).where(eq(schema.apiKeys.userId, u.id))
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id))
  await enqueue('user.delete', { userId: u.id }, { maxAttempts: 5 })
  return c.json({ ok: true }, 200)
})
