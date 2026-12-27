import { createRoute, z } from '@hono/zod-openapi'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { db, rows, schema } from '../db'
import { audit } from '../lib/audit'
import { currentUser, requireUser } from '../lib/auth'
import { cloneAsset, partnerOf, partnerShared } from '../lib/duo'
import { fail } from '../lib/errors'
import { router } from '../lib/router'
import { getSettings } from '../lib/settings'
import { enqueue } from '../jobs/queue'
import { body, errors, json, OkSchema, secured } from './schemas'

export const duoRoutes = router()
duoRoutes.use('/duo', requireUser)
duoRoutes.use('/duo/*', requireUser)
const tags = ['Duo']

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Person = z.object({ id: z.string().uuid(), name: z.string(), email: z.string() })
const DuoStatus = z.object({
  enabled: z.boolean().openapi({ description: 'An admin can turn Duo off for the whole server' }),
  duo: z.object({
    id: z.string().uuid(),
    status: z.enum(['pending', 'active']),
    invitedByMe: z.boolean(),
    partner: Person,
    myShareSince: date.nullable().openapi({ description: 'I share photos taken on or after this date (null = everything)' }),
    myAutoSave: z.boolean().openapi({ description: 'Copy what my partner shares into my own library automatically' }),
    partnerShareSince: date.nullable(),
    partnerAutoSave: z.boolean(),
    sharedWithMe: z.number().openapi({ description: 'Items my partner shares with me' }),
    savedBytes: z.number().openapi({ description: 'Disk space saved because files we both have are stored once' }),
    createdAt: z.string(),
    acceptedAt: z.string().nullable(),
  }).nullable(),
}).openapi('DuoStatus')

async function myDuo(uid: string) {
  const [r] = await rows<any>(sql`select d.id, d.status, d.invited_by_id, d.created_at, d.accepted_at,
      me.share_since::text my_since, me.auto_save my_auto, p.share_since::text p_since, p.auto_save p_auto,
      u.id pid, u.name pname, u.email pemail
    from duo_members me join duos d on d.id = me.duo_id
    join duo_members p on p.duo_id = d.id and p.user_id <> me.user_id
    join users u on u.id = p.user_id
    where me.user_id = ${uid} limit 1`)
  return r ?? null
}

async function status(uid: string): Promise<z.infer<typeof DuoStatus>> {
  const { sharing } = await getSettings()
  const r = await myDuo(uid)
  if (!r) return { enabled: sharing.duoEnabled, duo: null }
  let sharedWithMe = 0, savedBytes = 0
  const p = r.status === 'active' ? await partnerOf(uid) : null
  if (p) {
    const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.assets).where(partnerShared(p))
    sharedWithMe = n.n
    const [s] = await rows<{ b: number }>(sql`select coalesce(sum(m.size_bytes),0)::float8 b from assets m
      where m.owner_id = ${uid} and exists (select 1 from assets o where o.owner_id = ${p.id}
        and o.storage_location_id = m.storage_location_id and o.original_path = m.original_path)`)
    savedBytes = s.b
  }
  const iso = (v: any) => (v ? new Date(v).toISOString() : null)
  return {
    enabled: sharing.duoEnabled,
    duo: {
      id: r.id, status: r.status, invitedByMe: r.invited_by_id === uid, partner: { id: r.pid, name: r.pname, email: r.pemail },
      myShareSince: r.my_since, myAutoSave: !!r.my_auto, partnerShareSince: r.p_since, partnerAutoSave: !!r.p_auto,
      sharedWithMe, savedBytes, createdAt: iso(r.created_at)!, acceptedAt: iso(r.accepted_at),
    },
  }
}

async function requireEnabled() {
  if (!(await getSettings()).sharing.duoEnabled) fail(403, 'DUO_DISABLED', 'Duo is turned off on this server')
}

duoRoutes.openapi(createRoute({ method: 'get', path: '/duo', tags, security: secured, summary: 'My Duo (partner sharing) and any pending invite', responses: { 200: json(DuoStatus), ...errors } }),
  async (c) => c.json(await status(currentUser(c).id), 200))

duoRoutes.openapi(createRoute({
  method: 'post', path: '/duo/invite', tags, security: secured, summary: 'Invite someone on this server to pair libraries (one partner each)',
  request: { body: body(z.object({ userId: z.string().uuid(), shareSince: date.nullable().optional() }).openapi('DuoInvite')) },
  responses: { 200: json(DuoStatus), ...errors },
}), async (c) => {
  await requireEnabled()
  const me = currentUser(c)
  const b = c.req.valid('json')
  if (b.userId === me.id) fail(400, 'SELF', 'You cannot pair with yourself')
  const [u] = await db.select().from(schema.users).where(and(eq(schema.users.id, b.userId), eq(schema.users.status, 'active')))
  if (!u) fail(404, 'NOT_FOUND', 'That person was not found')
  const taken = await db.select({ u: schema.duoMembers.userId }).from(schema.duoMembers).where(inArray(schema.duoMembers.userId, [me.id, b.userId]))
  if (taken.some((t) => t.u === me.id)) fail(409, 'ALREADY_IN_DUO', 'You already have a Duo or a pending invite. End it first.')
  if (taken.length) fail(409, 'PARTNER_BUSY', `${u!.name} already has a Duo or a pending invite`)
  try {
    await db.transaction(async (tx) => {
      const [d] = await tx.insert(schema.duos).values({ invitedById: me.id }).returning()
      await tx.insert(schema.duoMembers).values([
        { duoId: d.id, userId: me.id, shareSince: b.shareSince ?? null },
        { duoId: d.id, userId: b.userId },
      ])
    })
  } catch {
    fail(409, 'PARTNER_BUSY', 'One of you already has a Duo or a pending invite')
  }
  await audit(c, 'duo.invite', { targetType: 'user', targetId: b.userId })
  return c.json(await status(me.id), 200)
})

duoRoutes.openapi(createRoute({
  method: 'post', path: '/duo/accept', tags, security: secured, summary: 'Accept the invite I received. Files we both have are merged into one stored copy.',
  request: { body: body(z.object({ shareSince: date.nullable().optional(), autoSave: z.boolean().optional() }).openapi('DuoAccept')) },
  responses: { 200: json(DuoStatus), ...errors },
}), async (c) => {
  await requireEnabled()
  const me = currentUser(c)
  const r = await myDuo(me.id)
  if (!r || r.status !== 'pending' || r.invited_by_id === me.id) fail(404, 'NO_INVITE', 'There is no invite to accept')
  const b = c.req.valid('json')
  await db.update(schema.duoMembers).set({ shareSince: b.shareSince ?? null, autoSave: b.autoSave ?? false })
    .where(and(eq(schema.duoMembers.duoId, r.id), eq(schema.duoMembers.userId, me.id)))
  await db.update(schema.duos).set({ status: 'active', acceptedAt: new Date() }).where(eq(schema.duos.id, r.id))
  await enqueue('duo.merge', { userIds: [me.id, r.pid] }, { priority: -1 })
  if (b.autoSave) await enqueue('duo.autosave', { userId: me.id }, { priority: -1 })
  if (r.p_auto) await enqueue('duo.autosave', { userId: r.pid }, { priority: -1 })
  await audit(c, 'duo.accept', { targetType: 'user', targetId: r.pid })
  return c.json(await status(me.id), 200)
})

duoRoutes.openapi(createRoute({
  method: 'post', path: '/duo/decline', tags, security: secured, summary: 'Decline an invite I received, or cancel one I sent',
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const me = currentUser(c)
  const r = await myDuo(me.id)
  if (!r || r.status !== 'pending') fail(404, 'NO_INVITE', 'There is no pending invite')
  await db.delete(schema.duos).where(eq(schema.duos.id, r.id))
  await audit(c, 'duo.decline', { targetType: 'user', targetId: r.pid })
  return c.json({ ok: true }, 200)
})

duoRoutes.openapi(createRoute({
  method: 'patch', path: '/duo', tags, security: secured, summary: 'Change what I share and whether I keep copies automatically',
  request: { body: body(z.object({ shareSince: date.nullable().optional(), autoSave: z.boolean().optional() }).openapi('DuoUpdate')) },
  responses: { 200: json(DuoStatus), ...errors },
}), async (c) => {
  const me = currentUser(c)
  const r = await myDuo(me.id)
  if (!r) fail(404, 'NO_DUO', 'You have no Duo')
  const b = c.req.valid('json')
  if (b.shareSince !== undefined || b.autoSave !== undefined) await db.update(schema.duoMembers).set({ shareSince: b.shareSince, autoSave: b.autoSave })
    .where(and(eq(schema.duoMembers.duoId, r.id), eq(schema.duoMembers.userId, me.id)))
  if (b.autoSave && !r.my_auto && r.status === 'active') await enqueue('duo.autosave', { userId: me.id }, { priority: -1 })
  return c.json(await status(me.id), 200)
})

duoRoutes.openapi(createRoute({
  method: 'delete', path: '/duo', tags, security: secured, summary: 'End the Duo. Nothing is deleted: photos either of you saved stay in your libraries.',
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  const me = currentUser(c)
  const r = await myDuo(me.id)
  if (!r) fail(404, 'NO_DUO', 'You have no Duo')
  await db.delete(schema.duos).where(eq(schema.duos.id, r.id))
  await audit(c, 'duo.end', { targetType: 'user', targetId: r.pid })
  return c.json({ ok: true }, 200)
})

duoRoutes.openapi(createRoute({
  method: 'post', path: '/duo/save', tags, security: secured,
  summary: 'Save partner photos to my own library (no new copy is stored; they stay mine if the Duo ends)',
  request: { body: body(z.object({ ids: z.array(z.string().uuid()).min(1).max(5000) }).openapi('DuoSaveRequest')) },
  responses: { 200: json(z.object({ saved: z.array(z.object({ id: z.string().uuid(), newId: z.string().uuid() })) }).openapi('DuoSaveResult')), ...errors },
}), async (c) => {
  const me = currentUser(c)
  const p = await partnerOf(me.id)
  if (!p) fail(404, 'NO_DUO', 'You have no active Duo')
  const list = await db.select().from(schema.assets).where(and(partnerShared(p!), inArray(schema.assets.id, c.req.valid('json').ids), ne(schema.assets.ownerId, me.id)))
  const saved: { id: string; newId: string }[] = []
  for (const a of list) {
    const { asset } = await cloneAsset(a, me.id)
    if (asset.deletedAt) await db.update(schema.assets).set({ deletedAt: null, updatedAt: new Date() }).where(eq(schema.assets.id, asset.id))
    saved.push({ id: a.id, newId: asset.id })
  }
  return c.json({ saved }, 200)
})
