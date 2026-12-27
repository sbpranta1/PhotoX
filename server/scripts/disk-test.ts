/**
 * Encrypted database disk: checks the server side of deploy/host/photox-disk with a fake host helper.
 * Starts its own server on a throwaway data folder (PGlite), so nothing else needs to be running.
 *   bun scripts/disk-test.ts
 */
import { createServer, type Socket } from 'node:net'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 8791, HELPER_PORT = 3398
const BASE = `http://127.0.0.1:${PORT}/api`
const dir = mkdtempSync(join(tmpdir(), 'photox-disk-'))
const PASS = 'disk test passphrase 1'
let pass = 0, failed = 0
const check = (name: string, ok: unknown, extra?: unknown) => { if (ok) { pass++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}`, extra ?? '') } }
const code = (r: { data: any }) => r.data?.error?.code
async function call(method: string, path: string, opts: { token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(BASE + path, { method, headers, body: opts.json === undefined ? undefined : JSON.stringify(opts.json) })
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  return { status: res.status, data: data as any }
}

// ---------- Fake host helper ----------
let mode: 'ok' | 'err' | 'silent' = 'err'
const TOKEN = 'ab'.repeat(32)
const got: string[] = []
const helper = createServer((s: Socket) => {
  let buf = ''
  s.setEncoding('utf8')
  s.on('data', (d: string) => {
    buf += d
    const nl = buf.indexOf('\n')
    if (nl < 0) return
    const line = buf.slice(0, nl)
    got.push(line)
    if (mode === 'silent') return
    if (mode === 'err') return void s.end('ERR this key does not open the database volume\n')
    s.end(line.startsWith('OPEN ') ? `OK opened ${TOKEN}\n` : line === `CLOSE ${TOKEN}` ? 'OK closed\n' : 'ERR wrong or missing close token\n')
  })
  s.on('error', () => {})
})
await new Promise<void>((r) => helper.listen(HELPER_PORT, '127.0.0.1', () => r()))

// ---------- Server ----------
const env = { ...process.env, PHOTOX_DATA_DIR: dir, PORT: String(PORT), PHOTOX_DISK_SOCKET: `tcp://127.0.0.1:${HELPER_PORT}`, PHOTOX_DISK_DB_WAIT_MS: '5000', PHOTOX_DEV_PASSPHRASE: '', DATABASE_URL: '', NODE_ENV: 'development' }
const srv = Bun.spawn(['bun', 'src/index.ts'], { env, stdout: 'pipe', stderr: 'inherit' })
let out = ''
const reader = (async () => { for await (const c of srv.stdout as any) out += new TextDecoder().decode(c) })()
const until = Date.now() + 30_000
while (!/setup code: (\S+)/.test(out)) {
  if (Date.now() > until) { console.log('server did not start:\n' + out); srv.kill(); process.exit(1) }
  await Bun.sleep(100)
}
const setupCode = /setup code: (\S+)/.exec(out)![1]
const pglite = join(dir, 'pglite')

try {
  console.log('Sealed, before any unlock')
  const info = await call('GET', '/server/info')
  check('server answers while the database is closed', info.status === 200 && info.data.vaultState === 'uninitialized', info.data)
  check('database not opened before the vault exists', !existsSync(pglite))
  check('other API calls are refused', (await call('GET', '/users/me')).status === 503)

  console.log('Helper refuses the key')
  const s1 = await call('POST', '/vault/setup', { json: { passphrase: PASS, setupCode } })
  check('setup still returns the recovery key', s1.status === 200 && typeof s1.data.recoveryKey === 'string' && s1.data.recoveryKey.length > 20, s1.data)
  check('setup warns that the disk did not open', String(s1.data.warning ?? '').includes('encrypted database disk'), s1.data.warning)
  check('helper got OPEN with a 32-byte key', /^OPEN [A-Za-z0-9+/]{43}=$/.test(got[0] ?? ''), got)
  check('server is sealed again', (await call('GET', '/vault/status')).data.state === 'sealed')
  check('database still not opened', !existsSync(pglite))
  const u1 = await call('POST', '/vault/unlock', { json: { secret: PASS } })
  check('unlock fails with the helper message', u1.status === 500 && String(u1.data?.error?.message).includes('does not open the database volume'), u1.data)
  check('still sealed', (await call('GET', '/vault/status')).data.state === 'sealed')
  check('a disk failure is not counted as a wrong passphrase', u1.data?.error?.code !== 'WRONG_PASSPHRASE')

  console.log('Helper unreachable')
  helper.close()
  const u2 = await call('POST', '/vault/unlock', { json: { secret: PASS } })
  check('clear message when the helper is down', u2.status === 500 && String(u2.data?.error?.message).includes('not reachable'), u2.data)
  await new Promise<void>((r) => helper.listen(HELPER_PORT, '127.0.0.1', () => r()))

  console.log('Helper opens the disk')
  mode = 'ok'
  got.length = 0
  const u3 = await call('POST', '/vault/unlock', { json: { secret: PASS } })
  check('unlock works', u3.status === 200 && u3.data.state === 'unlocked', u3.data)
  check('database opened only after the disk', existsSync(pglite))
  const key1 = got[0]
  check('OPEN sent once', got.length === 1 && key1?.startsWith('OPEN '), got)
  const su = await call('POST', '/auth/setup', { json: { name: 'Owner', email: 'owner@family.test', password: 'correct horse battery 1' } })
  check('first admin created', su.status === 201, su.data)
  const login = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1', deviceName: 'disk' } })
  const T = login.data.token as string

  console.log('Lock now closes the disk')
  got.length = 0
  const lk = await call('POST', '/vault/lock', { token: T })
  check('lock works', lk.status === 200, lk.data)
  check('helper got CLOSE with the token from OPEN', got.includes(`CLOSE ${TOKEN}`), got)
  check('sealed after lock', (await call('GET', '/vault/status')).data.state === 'sealed')

  console.log('Unlock again')
  got.length = 0
  const u4 = await call('POST', '/vault/unlock', { json: { secret: s1.data.recoveryKey } })
  check('recovery key unlocks', u4.status === 200, u4.data)
  check('same disk key every time (recovery key too)', got[0] === key1, { got, key1 })
  const login2 = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1', deviceName: 'disk' } })
  check('database reopened: the admin is still there', login2.status === 200 && !!login2.data.token, login2.data)
  const T2 = login2.data.token as string

  console.log('Changing the passphrase keeps the disk key')
  const slots = await call('GET', '/vault/slots', { token: T2 })
  const main = slots.data.slots?.find((s: any) => s.kind === 'passphrase')
  const ch = await call('POST', `/vault/slots/${main?.id}/passphrase`, { token: T2, json: { passphrase: 'a brand new disk passphrase', current: PASS } })
  check('passphrase changed', ch.status === 200, ch.data)
  await call('POST', '/vault/lock', { token: T2 })
  got.length = 0
  const u5 = await call('POST', '/vault/unlock', { json: { secret: 'a brand new disk passphrase' } })
  check('new passphrase unlocks', u5.status === 200, u5.data)
  check('disk key unchanged after a passphrase change', got[0] === key1, got)

  console.log('Host setup script derives the same key')
  const { PHOTOX_PASSPHRASE: _drop, ...keyEnv } = process.env
  const kp = Bun.spawn(['bun', 'scripts/vault-decrypt.ts', '--disk-key'], { env: { ...keyEnv, PHOTOX_DATA_DIR: dir }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  kp.stdin.write('a brand new disk passphrase\n'); kp.stdin.end()
  const keyOut = (await new Response(kp.stdout).text()).trim()
  await kp.exited
  check('vault-decrypt --disk-key prints only the key', /^[A-Za-z0-9+/]{43}=$/.test(keyOut), keyOut.slice(0, 60))
  check('it matches what the server sent', `OPEN ${keyOut}` === key1)
  const bad = Bun.spawn(['bun', 'scripts/vault-decrypt.ts', '--disk-key'], { env: { ...keyEnv, PHOTOX_DATA_DIR: dir }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  bad.stdin.write('wrong passphrase entirely\n'); bad.stdin.end()
  const badOut = (await new Response(bad.stdout).text()).trim()
  check('wrong passphrase: no key, non-zero exit', badOut === '' && (await bad.exited) !== 0, badOut)
} finally {
  srv.kill()
  await srv.exited
  void reader
  helper.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${pass} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
