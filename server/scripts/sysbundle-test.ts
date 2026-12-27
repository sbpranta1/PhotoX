/** System bundle checks (src/lib/sysbundle.ts and scripts/sysbundle.ts):  bun scripts/sysbundle-test.ts */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

const dir = await mkdtemp(join(tmpdir(), 'photox-sysbundle-'))
process.env.PHOTOX_DATA_DIR = dir
const sb = await import('../src/lib/sysbundle')
const vault = await import('../src/lib/vault')

let passed = 0
let failed = 0
function check(name: string, ok: boolean, extra = '') {
  if (ok) passed++
  else { failed++; console.error(`FAIL ${name} ${extra}`) }
}
function throws(name: string, fn: () => unknown, msg?: RegExp) {
  try { fn(); check(name, false, '(no error)') } catch (e: any) { check(name, !msg || msg.test(e?.message ?? ''), e?.message) }
}

// ---- key derivation ----
const seed = randomBytes(32)
const k1 = sb.keysFromSeed(seed)
const k2 = sb.keysFromSeed(Buffer.from(seed))
check('public key is 32 bytes', k1.publicRaw.length === 32)
check('same seed gives the same key', k1.publicRaw.equals(k2.publicRaw))
check('other seed gives another key', !sb.keysFromSeed(randomBytes(32)).publicRaw.equals(k1.publicRaw))
throws('short seed refused', () => sb.keysFromSeed(Buffer.alloc(16)))

// ---- key line ----
const id = '6f1c2a5e-4b3d-4e8f-9a0b-1c2d3e4f5a6b'
const line = sb.formatKeyLine(id, k1.publicRaw)
const parsed = sb.parseKeyLine(line + '\n')
check('key line roundtrip', parsed.vaultId === id && parsed.publicRaw.equals(k1.publicRaw))
throws('garbage key line refused', () => sb.parseKeyLine('photox-system-key 1 nope AAAA'))
throws('key line with extra text refused', () => sb.parseKeyLine(line + ' x; rm -rf /'))

// ---- seal / open ----
const plain = randomBytes(300_000)
const sealed = sb.seal(k1.publicRaw, plain)
check('sealed starts with PXS1', sealed.subarray(0, 4).toString() === 'PXS1')
check('sealed is not the plain text', !sealed.includes(plain.subarray(0, 64)))
check('recipient is readable without a key', sb.recipientOf(sealed).equals(k1.publicRaw))
check('open gives the original', sb.open(k1, sealed).equals(plain))
check('two seals differ (fresh ephemeral key)', !sb.seal(k1.publicRaw, plain).equals(sealed))
throws('other vault refused', () => sb.open(sb.keysFromSeed(randomBytes(32)), sealed), /different PhotoX vault/)
for (const [what, at] of [['ephemeral key', 40], ['nonce', 70], ['ciphertext', 5000], ['tag', sealed.length - 3]] as const) {
  const bad = Buffer.from(sealed); bad[at] ^= 1
  throws(`flipped ${what} refused`, () => sb.open(k1, bad), /damaged/)
}
{
  const bad = Buffer.from(sealed); bad[10] ^= 1
  throws('changed recipient refused', () => sb.open(k1, bad), /different PhotoX vault/)
}
throws('truncated refused', () => sb.open(k1, sealed.subarray(0, sealed.length - 1)), /damaged/)
throws('tiny input refused', () => sb.recipientOf(Buffer.from('PXS1')), /Not a PhotoX system bundle/)
throws('wrong magic refused', () => sb.recipientOf(Buffer.concat([Buffer.from('PXE1'), sealed.subarray(4)])), /Not a PhotoX system bundle/)
throws('bad public key refused', () => sb.seal(Buffer.alloc(31), plain))
check('one byte bundle works', sb.open(k1, sb.seal(k1.publicRaw, Buffer.from('x'))).toString() === 'x')

// ---- with a real vault and the command-line tool ----
const pass = 'correct horse battery staple'
const { recoveryKey } = await vault.setup(pass)
await sb.writeSystemPublicKey()
const pubText = await readFile(join(dir, sb.PUBLIC_KEY_FILE), 'utf8')
const pub = sb.parseKeyLine(pubText)
check('public key file names the vault', pub.vaultId === vault.vaultId())
check('public key file matches the vault keys', pub.publicRaw.equals(sb.vaultSystemKeys().publicRaw))
const mtime1 = (await Bun.file(join(dir, sb.PUBLIC_KEY_FILE)).stat()).mtimeMs
await sb.writeSystemPublicKey()
check('unchanged key file is not rewritten', (await Bun.file(join(dir, sb.PUBLIC_KEY_FILE)).stat()).mtimeMs === mtime1)
await vault.lock()
throws('vault keys need the unlocked vault', () => sb.vaultSystemKeys())

const script = join(import.meta.dir, 'sysbundle.ts')
async function run(args: string[], stdin: Buffer | string, env: Record<string, string> = {}) {
  const p = Bun.spawn(['bun', script, ...args], { stdin: new Blob([stdin]), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PHOTOX_DATA_DIR: dir, ...env } })
  const [out, err, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited])
  return { out: Buffer.from(out), err, code }
}
const tar = randomBytes(2_000_000)
const s = await run(['seal', pubText.trim()], tar)
check('cli seal works', s.code === 0 && s.out.subarray(0, 4).toString() === 'PXS1', s.err)
const file = join(dir, 'photox-system.pxs')
await writeFile(file, s.out)
const r = await run(['recipient', file], '')
check('cli recipient', r.code === 0 && r.out.toString().trim() === pub.publicRaw.toString('base64'), r.err)
const o = await run(['open', file], pass + '\n')
check('cli open with the passphrase', o.code === 0 && o.out.equals(tar), o.err)
const o2 = await run(['open', file], '', { PHOTOX_PASSPHRASE: recoveryKey })
check('cli open with the recovery key', o2.code === 0 && o2.out.equals(tar), o2.err)
const o3 = await run(['open', file], 'wrong passphrase here\n')
check('cli open with a wrong passphrase fails', o3.code === 1 && o3.out.length === 0 && /wrong passphrase/.test(o3.err), o3.err)
const other = sb.seal(sb.keysFromSeed(randomBytes(32)).publicRaw, tar)
await writeFile(file, other)
const o4 = await run(['open', file], pass + '\n')
check('cli open of another vault\'s bundle fails', o4.code === 1 && o4.out.length === 0 && /different PhotoX vault/.test(o4.err), o4.err)
const e1 = await run(['seal', 'photox-system-key 1 bad'], tar)
check('cli seal with a bad key fails', e1.code === 1 && e1.out.length === 0)
const e2 = await run(['seal', pubText.trim()], '')
check('cli seal of nothing fails', e2.code === 1 && e2.out.length === 0)
const e3 = await run(['open', join(dir, 'missing.pxs')], pass + '\n')
check('cli open of a missing file fails', e3.code === 1)
const e4 = await run(['frobnicate'], '')
check('cli unknown command', e4.code === 2)

await rm(dir, { recursive: true, force: true })
console.log(`sysbundle: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
