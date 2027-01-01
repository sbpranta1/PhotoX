import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { router } from '../../lib/router'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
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
import { MAX_TRANSFER, transferAssets } from '../../lib/transfer'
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

// ---- Moving photos and videos to another person -------------------------------------------------------
// The admin finds items by name, type and date only: this list never carries a thumbnail, a preview, a
// place or a caption, and nothing here serves a file, so moving someone's video doesn't mean seeing it.

const AdminItem = z.object({
  id: z.string().uuid(),
  filename: z.string(),
  type: z.enum(['image', 'video']),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  takenAt: z.string().openapi({ description: 'Local time the photo was taken (no time zone)' }),
  uploadedAt: z.string(),
  durationMs: z.number().int().nullable(),
  isArchived: z.boolean(),
  isLivePhoto: z.boolean(),
}).openapi('AdminItem')

const AdminItemPage = z.object({
  items: z.array(AdminItem),
  total: z.number().int().openapi({ description: 'Items matching the filter (Locked folder and Trash never count)' }),
  nextCursor: z.number().int().nullable(),
}).openapi('AdminItemPage')

adminUserRoutes.openapi(createRoute({
  method: 'get', path: '/admin/users/{id}/items', tags, security: secured,
  summary: 'A person\'s photos and videos by name and date, to move them (no thumbnails)',
  description: 'Newest upload first (or newest taken with sort=taken). Leaves out the Locked folder, the Trash and the video half of Live Photos. Opening the first page of someone else\'s list is written to the audit log.',
  request: {
    params: IdParam,
    query: z.object({
      q: z.string().trim().max(200).optional().openapi({ description: 'Part of the file name' }),
      type: z.enum(['image', 'video']).optional(),
      sort: z.enum(['uploaded', 'taken']).default('uploaded'),
      cursor: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(200).default(100),
    }),
  },
  responses: { 200: json(AdminItemPage), ...errors },
}), async (c) => {
  const target = await getUser(c.req.valid('param').id)
  const { q, type, sort, cursor, limit } = c.req.valid('query')
  const a = schema.assets
  const like = q ? '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%' : null
  const where = and(eq(a.ownerId, target.id), isNull(a.deletedAt), eq(a.isLocked, false), eq(a.isLiveMotion, false),
    type ? eq(a.type, type) : undefined, like ? sql`${a.originalFilename} ilike ${like}` : undefined)
  const order = sort === 'taken' ? [desc(a.takenAt), desc(a.id)] : [desc(a.createdAt), desc(a.id)]
  const list = await db.select({
    id: a.id, filename: a.originalFilename, type: a.type, mimeType: a.mimeType, sizeBytes: a.sizeBytes, takenAt: a.takenAt,
    uploadedAt: a.createdAt, durationMs: a.durationMs, isArchived: a.isArchived, live: a.livePhotoVideoId,
  }).from(a).where(where).orderBy(...order).limit(limit + 1).offset(cursor)
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(a).where(where)
  if (!cursor && target.id !== currentUser(c).id) {
    await audit(c, 'admin.user.items_listed', { targetType: 'user', targetId: target.id, details: { email: target.email, q: q ?? null, type: type ?? null } })
  }
  const more = list.length > limit
  return c.json({
    items: list.slice(0, limit).map(({ live, ...r }) => ({ ...r, uploadedAt: r.uploadedAt.toISOString(), isLivePhoto: !!live })),
    total: n, nextCursor: more ? cursor + limit : null,
  }, 200)
})

const TransferRequest = z.object({
  assetIds: z.array(z.string().uuid()).min(1).max(MAX_TRANSFER),
  toUserId: z.string().uuid(),
}).openapi('TransferRequest')

const TransferResultSchema = z.object({
  moved: z.number().int(),
  movedIds: z.array(z.string().uuid()),
  bytes: z.number().int().openapi({ description: 'Storage that now counts for the new owner' }),
  skipped: z.array(z.object({ id: z.string(), filename: z.string().nullable(), reason: z.string() })),
}).openapi('TransferResult')

adminUserRoutes.openapi(createRoute({
  method: 'post', path: '/admin/transfer', tags, security: secured, summary: 'Give photos and videos to another person',
  description: 'Changes who owns each item. Works for any account. Nothing on disk is copied. The Live Photo video half moves with its photo. Items in the Locked folder or Trash, items already theirs and files they already have are skipped with a reason. Refused as a whole (413) when it would put them over their storage quota. Never into the calling admin\'s own account (403), so an admin can\'t get to see anyone\'s photos this way, nor into a disabled account (400).',
  request: { body: body(TransferRequest) },
  responses: { 200: json(TransferResultSchema), ...errors, 413: json(z.any(), 'Over their storage quota') },
}), async (c) => {
  const { assetIds, toUserId } = c.req.valid('json')
  const to = await getUser(toUserId)
  // Moving someone's photos into your own account would let you open them.
  if (to.id === currentUser(c).id) fail(403, 'NOT_TO_YOURSELF', "Photos can't be moved into your own account, so that nobody's photos become visible to you")
  if (to.status !== 'active') fail(400, 'USER_DISABLED', `${to.name}'s account is disabled. Turn it back on first`)
  const r = await transferAssets(assetIds, to)
  if (r.moved) {
    await audit(c, 'admin.assets.transferred', {
      targetType: 'user', targetId: to.id,
      details: { to: to.email, from: r.from, moved: r.moved, bytes: r.bytes, skipped: r.skipped.length, ids: r.movedIds.slice(0, 100) },
    })
  }
  return c.json({ moved: r.moved, movedIds: r.movedIds, bytes: r.bytes, skipped: r.skipped }, 200)
})
