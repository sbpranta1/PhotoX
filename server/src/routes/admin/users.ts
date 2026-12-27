import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { router } from '../../lib/router'
import { desc, eq, sql } from 'drizzle-orm'
import { db, rows, schema } from '../../db'
import { audit } from '../../lib/audit'
import { currentUser, hashPassword, publicUser, validatePasswordStrength } from '../../lib/auth'
import { requestOrigin, type AppEnv, type Ctx } from '../../lib/context'
import { randomUUID } from 'node:crypto'
import { randomToken, tokenHash } from '../../lib/crypto'
import { insertUser, inviteSeal, updateUser } from '../../lib/integrity'
import { fail, notFound } from '../../lib/errors'
import { getSettings } from '../../lib/settings'
import { enqueue } from '../../jobs/queue'
import { body, errors, IdParam, json, OkSchema, secured, UserSchema } from '../schemas'

export const adminUserRoutes = router()
const tags = ['Admin: Users']

const AdminUser = UserSchema.extend({ photos: z.number(), videos: z.number(), bytes: z.number() }).openapi('AdminUser')

async function getUser(id: string) {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, id))
  if (!u) notFound('User')
  return u!
}

function tempPassword() {
  // readable, 16 chars, ~80 bits
  return randomToken(12).replace(/[-_]/g, 'x').slice(0, 16)
}

adminUserRoutes.openapi(createRoute({ method: 'get', path: '/admin/users', tags, security: secured, summary: 'All users with storage usage', responses: { 200: json(z.array(AdminUser)), ...errors } }), async (c) => {
  const users = await db.select().from(schema.users).orderBy(schema.users.createdAt)
  const usage = await rows<any>(sql`select owner_id, count(*) filter (where type='image')::int as photos, count(*) filter (where type='video')::int as videos, coalesce(sum(size_bytes),0)::float8 as bytes from assets group by owner_id`)
  const map = new Map(usage.map((u) => [u.owner_id, u]))
  return c.json(users.map((u) => ({ ...publicUser(u), photos: map.get(u.id)?.photos ?? 0, videos: map.get(u.id)?.videos ?? 0, bytes: Number(map.get(u.id)?.bytes ?? 0) })), 200)
})

const CreateUser = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(['admin', 'user']).default('user'),
  password: z.string().max(256).optional().openapi({ description: 'Leave empty to generate a temporary password' }),
  quotaBytes: z.number().int().positive().nullable().optional(),
  mustChangePassword: z.boolean().default(true),
}).openapi('AdminCreateUserRequest')

adminUserRoutes.openapi(createRoute({
  method: 'post', path: '/admin/users', tags, security: secured, summary: 'Add a user directly',
  request: { body: body(CreateUser) },
  responses: { 201: json(z.object({ user: UserSchema, temporaryPassword: z.string().nullable() }).openapi('AdminCreatedUser')), ...errors },
}), async (c) => {
  const b = c.req.valid('json')
  const [exists] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, b.email))
  if (exists) fail(409, 'EMAIL_TAKEN', 'A user with this email already exists')
  const generated = b.password ? null : tempPassword()
  const pw = b.password || generated!
  if (b.password) validatePasswordStrength(b.password)
  const s = await getSettings()
  const u = await insertUser({
    name: b.name, email: b.email, role: b.role, passwordHash: await hashPassword(pw),
    quotaBytes: b.quotaBytes === undefined ? s.registration.defaultQuotaBytes : b.quotaBytes, mustChangePassword: b.mustChangePassword || !!generated,
  })
  await audit(c, 'admin.user.created', { targetType: 'user', targetId: u.id, details: { email: u.email, role: u.role } })
  return c.json({ user: publicUser(u), temporaryPassword: generated }, 201)
})

const PatchUser = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  email: z.string().trim().toLowerCase().email().optional(),
  role: z.enum(['admin', 'user']).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  quotaBytes: z.number().int().positive().nullable().optional(),
}).openapi('AdminUpdateUserRequest')

adminUserRoutes.openapi(createRoute({ method: 'patch', path: '/admin/users/{id}', tags, security: secured, summary: 'Edit a user', request: { params: IdParam, body: body(PatchUser) }, responses: { 200: json(UserSchema), ...errors } }), async (c) => {
  const target = await getUser(c.req.valid('param').id)
  const b = c.req.valid('json')
  const me = currentUser(c)
  if (target.isOwner && ((b.role && b.role !== 'admin') || b.status === 'disabled')) fail(400, 'OWNER_PROTECTED', 'The owner account cannot be demoted or disabled')
  if (target.id === me.id && (b.role === 'user' || b.status === 'disabled')) fail(400, 'SELF_PROTECTED', 'You cannot demote or disable yourself')
  if (b.email && b.email !== target.email) {
    const [ex] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, b.email))
    if (ex) fail(409, 'EMAIL_TAKEN', 'A user with this email already exists')
  }
  const u = await updateUser(target.id, { ...b, updatedAt: new Date() })
  if (b.status === 'disabled') await db.delete(schema.sessions).where(eq(schema.sessions.userId, target.id))
  await audit(c, 'admin.user.updated', { targetType: 'user', targetId: u.id, details: b })
  return c.json(publicUser(u), 200)
})

adminUserRoutes.openapi(createRoute({
  method: 'delete', path: '/admin/users/{id}', tags, security: secured, summary: 'Delete a user and ALL their photos (runs in background)',
  request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const target = await getUser(c.req.valid('param').id)
  if (target.isOwner) fail(400, 'OWNER_PROTECTED', 'The owner account cannot be deleted')
  if (target.id === currentUser(c).id) fail(400, 'SELF_PROTECTED', 'You cannot delete yourself')
  await updateUser(target.id, { status: 'disabled' })
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, target.id))
  await enqueue('user.delete', { userId: target.id }, { maxAttempts: 5 })
  await audit(c, 'admin.user.deleted', { targetType: 'user', targetId: target.id, details: { email: target.email } })
  return c.json({ ok: true }, 200)
})

adminUserRoutes.openapi(createRoute({
  method: 'post', path: '/admin/users/{id}/reset-password', tags, security: secured, summary: 'Set a temporary password (user must change it at next sign-in)',
  request: { params: IdParam, body: body(z.object({ password: z.string().max(256).optional() })) },
  responses: { 200: json(z.object({ temporaryPassword: z.string() })), ...errors },
}), async (c) => {
  const target = await getUser(c.req.valid('param').id)
  const pw = c.req.valid('json').password || tempPassword()
  validatePasswordStrength(pw)
  await updateUser(target.id, { passwordHash: await hashPassword(pw), mustChangePassword: true, updatedAt: new Date() })
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, target.id))
  await audit(c, 'admin.user.password_reset', { targetType: 'user', targetId: target.id })
  return c.json({ temporaryPassword: pw }, 200)
})

adminUserRoutes.openapi(createRoute({ method: 'post', path: '/admin/users/{id}/reset-mfa', tags, security: secured, summary: 'Turn off a user\'s two-factor (lost phone)', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const target = await getUser(c.req.valid('param').id)
  await updateUser(target.id, { mfaEnabled: false, mfaSecret: null, updatedAt: new Date() })
  await db.delete(schema.recoveryCodes).where(eq(schema.recoveryCodes.userId, target.id))
  await audit(c, 'admin.user.mfa_reset', { targetType: 'user', targetId: target.id })
  return c.json({ ok: true }, 200)
})

adminUserRoutes.openapi(createRoute({ method: 'post', path: '/admin/users/{id}/sign-out', tags, security: secured, summary: 'Sign a user out everywhere', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  const target = await getUser(c.req.valid('param').id)
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, target.id))
  await audit(c, 'admin.user.signed_out', { targetType: 'user', targetId: target.id })
  return c.json({ ok: true }, 200)
})

// ---------- Invites ----------

const InviteSchema = z.object({
  id: z.string().uuid(), email: z.string().nullable(), role: z.enum(['admin', 'user']), status: z.enum(['pending', 'used', 'expired']),
  expiresAt: z.string(), createdAt: z.string(), usedAt: z.string().nullable(), usedBy: z.string().nullable(),
}).openapi('Invite')

async function inviteBaseUrl(c: Ctx) {
  const { server } = await getSettings()
  return (server.externalUrl || requestOrigin(c)).replace(/\/$/, '')
}

adminUserRoutes.openapi(createRoute({ method: 'get', path: '/admin/invites', tags, security: secured, summary: 'All invites', responses: { 200: json(z.array(InviteSchema)), ...errors } }), async (c) => {
  const list = await db.select({ inv: schema.invites, usedBy: schema.users.email }).from(schema.invites)
    .leftJoin(schema.users, eq(schema.users.id, schema.invites.usedById)).orderBy(desc(schema.invites.createdAt))
  const now = Date.now()
  return c.json(list.map(({ inv, usedBy }) => ({
    id: inv.id, email: inv.email, role: inv.role,
    status: inv.usedAt ? 'used' as const : inv.expiresAt.getTime() < now ? 'expired' as const : 'pending' as const,
    expiresAt: inv.expiresAt.toISOString(), createdAt: inv.createdAt.toISOString(), usedAt: inv.usedAt?.toISOString() ?? null, usedBy,
  })), 200)
})

adminUserRoutes.openapi(createRoute({
  method: 'post', path: '/admin/invites', tags, security: secured, summary: 'Create an invite link',
  request: { body: body(z.object({
    email: z.string().trim().toLowerCase().email().optional().openapi({ description: 'Lock the invite to one email (recommended)' }),
    role: z.enum(['admin', 'user']).default('user'),
    expiresInDays: z.number().int().min(1).max(30).default(7),
  }).openapi('CreateInviteRequest')) },
  responses: { 201: json(z.object({ url: z.string(), token: z.string(), invite: InviteSchema }).openapi('CreatedInvite')), ...errors },
}), async (c) => {
  const b = c.req.valid('json')
  if (b.email) {
    const [ex] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, b.email))
    if (ex) fail(409, 'EMAIL_TAKEN', 'That person already has an account')
  }
  const token = randomToken(24)
  const id = randomUUID(), th = tokenHash(token), invEmail = b.email ?? null
  const [inv] = await db.insert(schema.invites).values({
    id, email: invEmail, role: b.role, tokenHash: th, seal: inviteSeal({ id, tokenHash: th, role: b.role, email: invEmail }), createdById: currentUser(c).id, expiresAt: new Date(Date.now() + b.expiresInDays * 86400_000),
  }).returning()
  await audit(c, 'admin.invite.created', { targetType: 'invite', targetId: inv.id, details: { email: b.email ?? null, role: b.role } })
  return c.json({
    url: `${await inviteBaseUrl(c)}/invite/${token}`, token,
    invite: { id: inv.id, email: inv.email, role: inv.role, status: 'pending' as const, expiresAt: inv.expiresAt.toISOString(), createdAt: inv.createdAt.toISOString(), usedAt: null, usedBy: null },
  }, 201)
})

adminUserRoutes.openapi(createRoute({ method: 'delete', path: '/admin/invites/{id}', tags, security: secured, summary: 'Revoke an invite', request: { params: IdParam }, responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  await db.delete(schema.invites).where(eq(schema.invites.id, c.req.valid('param').id))
  await audit(c, 'admin.invite.revoked', { targetType: 'invite', targetId: c.req.valid('param').id })
  return c.json({ ok: true }, 200)
})
