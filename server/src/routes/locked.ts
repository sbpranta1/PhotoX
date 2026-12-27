import { createRoute, z } from '@hono/zod-openapi'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { updateUser } from '../lib/integrity'
import { db, schema } from '../db'
import { isUnlocked } from '../lib/access'
import { audit } from '../lib/audit'
import { currentUser, hashPassword, requireUser, verifyPassword } from '../lib/auth'
import { fail } from '../lib/errors'
import { hit, reset } from '../lib/ratelimit'
import { router } from '../lib/router'
import { body, errors, json, OkSchema, secured } from './schemas'

export const lockedRoutes = router()
lockedRoutes.use('/locked/*', requireUser)
const tags = ['Locked folder']

/** How long the Locked folder stays open after the PIN is entered. */
export const UNLOCK_MINUTES = 10
const Pin = z.string().regex(/^\d{4,12}$/, 'Use 4 to 12 digits')

const LockedStatus = z.object({
  hasPin: z.boolean(),
  unlocked: z.boolean(),
  unlockedUntil: z.string().nullable(),
  count: z.number().nullable().openapi({ description: 'Items in the folder (only while unlocked)' }),
  canUnlock: z.boolean().openapi({ description: 'False for API keys: only a signed-in session can open the folder' }),
}).openapi('LockedStatus')

lockedRoutes.openapi(createRoute({ method: 'get', path: '/locked/status', tags, security: secured, summary: 'Is a PIN set, and is the folder open right now?', responses: { 200: json(LockedStatus), ...errors } }), async (c) => {
  const u = currentUser(c)
  const open = isUnlocked(c)
  let count: number | null = null
  if (open) {
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.assets)
      .where(and(eq(schema.assets.ownerId, u.id), eq(schema.assets.isLocked, true), isNull(schema.assets.deletedAt), eq(schema.assets.isLiveMotion, false)))
    count = r.n
  }
  return c.json({ hasPin: !!u.lockedPinHash, unlocked: open, unlockedUntil: open ? c.get('lockedUntil')!.toISOString() : null, count, canUnlock: c.get('authKind') === 'session' }, 200)
})

lockedRoutes.openapi(createRoute({
  method: 'post', path: '/locked/pin', tags, security: secured,
  summary: 'Set or change the Locked folder PIN',
  description: 'Changing it needs the current PIN or your account password (use the password if you forgot the PIN). Setting it the first time needs your password if your account has one.',
  request: { body: body(z.object({ pin: Pin, currentPin: z.string().max(12).optional(), password: z.string().max(500).optional() }).openapi('SetPinRequest')) },
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const u = currentUser(c)
  const b = c.req.valid('json')
  const limit = hit(`pin:${u.id}`, 10, 15 * 60_000)
  if (!limit.ok) fail(429, 'RATE_LIMITED', `Too many attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minutes.`)
  const pwOk = !!b.password && !!u.passwordHash && await verifyPassword(b.password, u.passwordHash)
  const pinOk = !!b.currentPin && !!u.lockedPinHash && await verifyPassword(b.currentPin, u.lockedPinHash)
  if (u.lockedPinHash ? !(pwOk || pinOk) : (u.passwordHash && !pwOk)) fail(403, 'WRONG_PASSWORD', u.lockedPinHash ? 'Current PIN or password is wrong' : 'Password is wrong')
  await updateUser(u.id, { lockedPinHash: await hashPassword(b.pin), updatedAt: new Date() })
  // A new PIN closes the folder everywhere.
  await db.update(schema.sessions).set({ lockedUntil: null }).where(eq(schema.sessions.userId, u.id))
  reset(`pin:${u.id}`)
  await audit(c, u.lockedPinHash ? 'locked.pin.change' : 'locked.pin.set', { targetType: 'user', targetId: u.id })
  return c.json({ ok: true }, 200)
})

lockedRoutes.openapi(createRoute({
  method: 'post', path: '/locked/unlock', tags, security: secured, summary: `Open the Locked folder for ${UNLOCK_MINUTES} minutes on this device`,
  request: { body: body(z.object({ pin: z.string().max(12) }).openapi('UnlockRequest')) },
  responses: { 200: json(LockedStatus), ...errors, 429: json(z.any(), 'Too many attempts') },
}), async (c) => {
  const u = currentUser(c)
  if (c.get('authKind') !== 'session') fail(403, 'SESSION_REQUIRED', 'API keys cannot open the Locked folder')
  if (!u.lockedPinHash) fail(400, 'NO_PIN', 'Set a PIN first')
  const limit = hit(`unlock:${u.id}`, 5, 5 * 60_000)
  if (!limit.ok) fail(429, 'RATE_LIMITED', `Too many wrong PINs. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minutes.`)
  if (!(await verifyPassword(c.req.valid('json').pin, u.lockedPinHash!))) {
    await audit(c, 'locked.unlock.failed', { targetType: 'user', targetId: u.id })
    fail(403, 'WRONG_PIN', 'Wrong PIN')
  }
  reset(`unlock:${u.id}`)
  const until = new Date(Date.now() + UNLOCK_MINUTES * 60_000)
  await db.update(schema.sessions).set({ lockedUntil: until }).where(eq(schema.sessions.id, c.get('sessionId')!))
  c.set('lockedUntil', until)
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.assets)
    .where(and(eq(schema.assets.ownerId, u.id), eq(schema.assets.isLocked, true), isNull(schema.assets.deletedAt), eq(schema.assets.isLiveMotion, false)))
  return c.json({ hasPin: true, unlocked: true, unlockedUntil: until.toISOString(), count: r.n, canUnlock: true }, 200)
})

lockedRoutes.openapi(createRoute({ method: 'post', path: '/locked/lock', tags, security: secured, summary: 'Close the Locked folder on this device now', responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const sid = c.get('sessionId')
  if (sid) await db.update(schema.sessions).set({ lockedUntil: null }).where(eq(schema.sessions.id, sid))
  return c.json({ ok: true }, 200)
})
