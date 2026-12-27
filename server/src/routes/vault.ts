import { createRoute, z } from '@hono/zod-openapi'
import { audit } from '../lib/audit'
import { requireAdmin, requireUser } from '../lib/auth'
import { fail } from '../lib/errors'
import { hit } from '../lib/ratelimit'
import { router } from '../lib/router'
import { clientIp } from '../lib/context'
import * as vault from '../lib/vault'
import { body, errors, json, OkSchema, secured } from './schemas'

export const vaultRoutes = router()
const tags = ['Vault']

const VaultStatus = z.object({
  state: z.enum(['uninitialized', 'sealed', 'unlocked']).openapi({ description: 'uninitialized: set a passphrase first. sealed: type the passphrase. unlocked: normal use.' }),
  retryAfter: z.number().openapi({ description: 'Seconds to wait before the next unlock attempt (0 = now)' }),
  minPassphrase: z.number(),
}).openapi('VaultStatus')

const status = () => ({ state: vault.state(), retryAfter: vault.unlockRetryAfter(), minPassphrase: vault.MIN_PASSPHRASE })

vaultRoutes.openapi(createRoute({ method: 'get', path: '/vault/status', tags, summary: 'Is the server locked? (works while sealed)', responses: { 200: json(VaultStatus) } }), (c) => c.json(status(), 200))

const Passphrase = z.string().min(vault.MIN_PASSPHRASE, `Use at least ${vault.MIN_PASSPHRASE} characters`).max(1024)
const RecoveryKey = z.object({
  recoveryKey: z.string().openapi({ description: 'Shown once. Write it down: with the passphrase lost, it is the only way back in.' }),
  warning: z.string().optional(),
}).openapi('RecoveryKey')

vaultRoutes.openapi(createRoute({
  method: 'post', path: '/vault/setup', tags, summary: 'Create the vault (first start only)',
  description: 'Needs the one-time setup code printed in the server console, so nobody else who reaches the site first can claim it.',
  request: { body: body(z.object({ passphrase: Passphrase, setupCode: z.string().max(64) }).openapi('VaultSetupRequest')) },
  responses: { 200: json(RecoveryKey), ...errors, 409: json(z.any(), 'Already set up'), 429: json(z.any(), 'Too many attempts') },
}), async (c) => {
  if (vault.state() !== 'uninitialized') fail(409, 'ALREADY_SETUP', 'The vault is already set up')
  const limit = hit(`vault-setup:${clientIp(c) ?? '?'}`, 10, 15 * 60_000)
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Too many attempts, try again later', { retryAfter: limit.retryAfterSec })
  const b = c.req.valid('json')
  if (!vault.checkSetupCode(b.setupCode)) fail(403, 'WRONG_SETUP_CODE', 'The setup code is wrong. It is printed in the server console (docker compose logs photox).')
  try {
    const r = await vault.setup(b.passphrase)
    await audit(c, 'vault.setup')
    return c.json(r, 200)
  } catch (e: any) {
    // The vault was created but starting up failed: the recovery key must still reach the user.
    if (e?.recoveryKey) return c.json({ recoveryKey: e.recoveryKey, warning: `The vault was created but the server could not start: ${e.message}` }, 200)
    fail(400, 'SETUP_FAILED', e?.message ?? 'Setup failed')
  }
  return c.json({ recoveryKey: '' }, 200)
})

vaultRoutes.openapi(createRoute({
  method: 'post', path: '/vault/unlock', tags, summary: 'Unlock the server with the passphrase or the recovery key',
  request: { body: body(z.object({ secret: z.string().min(1).max(1024) }).openapi('VaultUnlockRequest')) },
  responses: { 200: json(VaultStatus), ...errors, 429: json(z.any(), 'Wait before trying again'), 500: json(z.any(), 'Unlocked but could not start') },
}), async (c) => {
  if (vault.state() === 'uninitialized') fail(400, 'NOT_SETUP', 'The vault is not set up yet')
  if (vault.state() === 'unlocked') return c.json(status(), 200)
  let r: vault.UnlockResult
  try {
    r = await vault.unlock(c.req.valid('json').secret)
  } catch (e: any) {
    console.error('[vault] unlocked, but start-up failed:', e)
    fail(500, 'START_FAILED', e?.message ?? 'The server could not start after unlocking')
  }
  if (!r!.ok) {
    console.warn(`[vault] wrong passphrase from ${clientIp(c) ?? 'unknown address'}`)
    if (r!.retryAfter > 0) fail(429, 'WRONG_PASSPHRASE', `Wrong passphrase. Wait ${r!.retryAfter} seconds before trying again.`, { retryAfter: r!.retryAfter })
    fail(403, 'WRONG_PASSPHRASE', 'Wrong passphrase', { retryAfter: 0 })
  }
  const slot = (r! as Extract<vault.UnlockResult, { ok: true }>).slot
  await audit(c, 'vault.unlock', { details: { key: slot.label, kind: slot.kind } })
  console.log(`[vault] unlocked with "${slot.label}"`)
  return c.json(status(), 200)
})

// ---------- Managing keys (admin, unlocked) ----------
const admin = router()
admin.use('/vault/lock', requireUser, requireAdmin)
admin.use('/vault/slots', requireUser, requireAdmin)
admin.use('/vault/slots/*', requireUser, requireAdmin)
admin.use('/vault/recovery', requireUser, requireAdmin)

const Confirm = z.string().min(1).max(1024).openapi({ description: 'A current passphrase or the recovery key, to confirm' })
async function confirm(secret: string) {
  if (!(await vault.verifySecret(secret))) {
    const wait = vault.unlockRetryAfter()
    fail(wait > 0 ? 429 : 403, 'WRONG_PASSPHRASE', wait > 0 ? `Wrong passphrase. Wait ${wait} seconds.` : 'Wrong passphrase', { retryAfter: wait })
  }
}
const asBadRequest = async <T>(fn: () => Promise<T>) => {
  try { return await fn() } catch (e: any) { return fail(400, 'VAULT', e?.message ?? 'Vault change failed') }
}

admin.openapi(createRoute({
  method: 'post', path: '/vault/lock', tags, security: secured, summary: 'Lock the server now (forgets every key until someone unlocks it again)',
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  await audit(c, 'vault.lock')
  console.warn('[vault] locked by an admin')
  await vault.lock()
  return c.json({ ok: true }, 200)
})

const Slot = z.object({ id: z.string(), kind: z.enum(['passphrase', 'recovery']), label: z.string(), createdAt: z.string() }).openapi('VaultKey')

admin.openapi(createRoute({ method: 'get', path: '/vault/slots', tags, security: secured, summary: 'Passphrases and recovery key that can unlock the server', responses: { 200: json(z.object({ slots: z.array(Slot) })), ...errors } }), (c) => c.json({ slots: vault.slots() }, 200))

admin.openapi(createRoute({
  method: 'post', path: '/vault/slots', tags, security: secured, summary: 'Add another passphrase (for example one for a family member)',
  request: { body: body(z.object({ passphrase: Passphrase, label: z.string().trim().min(1).max(60), current: Confirm }).openapi('AddVaultKeyRequest')) },
  responses: { 201: json(Slot), ...errors, 429: json(z.any(), 'Too many wrong passphrases') },
}), async (c) => {
  const b = c.req.valid('json')
  await confirm(b.current)
  const slot = await asBadRequest(() => vault.addPassphrase(b.passphrase, b.label))
  await audit(c, 'vault.key.add', { details: { label: b.label } })
  return c.json(slot, 201)
})

const SlotId = z.object({ id: z.string().uuid().openapi({ param: { name: 'id', in: 'path' } }) })

admin.openapi(createRoute({
  method: 'post', path: '/vault/slots/{id}/passphrase', tags, security: secured, summary: 'Change a passphrase',
  request: { params: SlotId, body: body(z.object({ passphrase: Passphrase, current: Confirm }).openapi('ChangeVaultKeyRequest')) },
  responses: { 200: json(OkSchema), ...errors, 429: json(z.any(), 'Too many wrong passphrases') },
}), async (c) => {
  const b = c.req.valid('json')
  await confirm(b.current)
  await asBadRequest(() => vault.changePassphrase(c.req.valid('param').id, b.passphrase))
  await audit(c, 'vault.key.change', { targetId: c.req.valid('param').id })
  return c.json({ ok: true }, 200)
})

admin.openapi(createRoute({
  method: 'post', path: '/vault/slots/{id}/remove', tags, security: secured, summary: 'Remove a passphrase (the last one cannot be removed)',
  request: { params: SlotId, body: body(z.object({ current: Confirm }).openapi('RemoveVaultKeyRequest')) },
  responses: { 200: json(OkSchema), ...errors, 429: json(z.any(), 'Too many wrong passphrases') },
}), async (c) => {
  await confirm(c.req.valid('json').current)
  await asBadRequest(() => vault.removeSlot(c.req.valid('param').id))
  await audit(c, 'vault.key.remove', { targetId: c.req.valid('param').id })
  return c.json({ ok: true }, 200)
})

admin.openapi(createRoute({
  method: 'post', path: '/vault/recovery', tags, security: secured, summary: 'Make a new recovery key (the old one stops working)',
  request: { body: body(z.object({ current: Confirm }).openapi('NewRecoveryKeyRequest')) },
  responses: { 200: json(RecoveryKey), ...errors, 429: json(z.any(), 'Too many wrong passphrases') },
}), async (c) => {
  await confirm(c.req.valid('json').current)
  const r = await vault.regenerateRecovery()
  await audit(c, 'vault.recovery.regenerate')
  return c.json(r, 200)
})

vaultRoutes.route('/', admin)
