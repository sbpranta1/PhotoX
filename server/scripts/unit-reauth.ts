/**
 * Re-authentication for irreversible actions. An account with no password, code or passkey (Google-only)
 * may only delete itself from a session that signed in within the last few minutes.
 *   bun scripts/unit-reauth.ts
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'photox-reauth-'))
process.env.PHOTOX_DATA_DIR = dir
process.env.PHOTOX_DEV_PASSPHRASE = 'reauth test passphrase 1'

const dbModule = await import('../src/db')
const { schema, initDb, closeDb } = dbModule
await initDb()
const { db } = dbModule
const { Hono } = await import('hono')
const { requireRecentAuth, FRESH_SIGN_IN_MS } = await import('../src/lib/reauth')

let passed = 0, failed = 0
const check = (name: string, ok: unknown, extra?: unknown) => {
  if (ok) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}`, extra ?? '') }
}

const [google] = await db.insert(schema.users).values({ email: 'g@family.test', name: 'g', passwordHash: null, role: 'user' }).returning()
const session = async (ageMs: number) => (await db.insert(schema.sessions).values({
  userId: google!.id, tokenHash: crypto.randomUUID(), createdAt: new Date(Date.now() - ageMs), expiresAt: new Date(Date.now() + 86_400_000),
}).returning())[0]!.id

const app = new Hono()
app.post('/try', async (c: any) => {
  const sid = c.req.header('x-session') || null
  const irreversible = c.req.header('x-irreversible') === '1'
  c.set('user', google)
  c.set('sessionId', sid)
  try {
    await requireRecentAuth(c, google!, {}, { irreversible })
    return c.json({ ok: true })
  } catch (e: any) {
    return c.json({ ok: false, code: e.code, status: e.status, extra: e.extra })
  }
})
const attempt = async (sid: string | null, irreversible: boolean) =>
  (await app.request('/try', { method: 'POST', headers: { 'x-session': sid ?? '', 'x-irreversible': irreversible ? '1' : '0' } })).json() as Promise<any>

console.log('Google-only account, nothing stronger than the session')
const fresh = await session(60_000)
const stale = await session(FRESH_SIGN_IN_MS + 60_000)
check('a reversible action (adding a first passkey) still needs only the session', (await attempt(stale, false)).ok === true)
check('deleting from a session signed in a minute ago is allowed', (await attempt(fresh, true)).ok === true)
const r = await attempt(stale, true)
check('deleting from an old session is refused', r.ok === false && r.status === 403 && r.code === 'REAUTH_REQUIRED', r)
check('and the refusal tells the app to ask for a fresh Google sign-in', r.extra?.freshSignIn === true, r)
const k = await attempt(null, true)
check('an API key (no session at all) can never delete the account', k.ok === false && k.code === 'REAUTH_REQUIRED', k)
const unknown = await attempt(crypto.randomUUID(), true)
check('nor can a session id that does not exist', unknown.ok === false && unknown.code === 'REAUTH_REQUIRED', unknown)

await closeDb()
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
