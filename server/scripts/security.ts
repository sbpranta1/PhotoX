// Security checks against a running server, after scripts/smoke.ts has set it up.
// Start the server with CLAMAV_HOST=127.0.0.1 CLAMAV_PORT=3399 so it talks to the fake ClamAV below.
//   BASE=http://127.0.0.1:8787 DATA=./data PHOTOX_DEV_PASSPHRASE=... bun scripts/security.ts
import { createServer } from 'node:net'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'

const BASE = (process.env.BASE ?? 'http://127.0.0.1:8787') + '/api'
const DATA = process.env.DATA ?? './data'
const PASS = process.env.PHOTOX_DEV_PASSPHRASE ?? 'dev passphrase 123'
let pass = 0, failed = 0
function check(name: string, ok: unknown, extra?: unknown) {
  if (ok) { pass++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}`, extra ?? '') }
}
const code = (r: { data: any }) => r.data?.error?.code ?? r.data?.code
async function call(method: string, path: string, opts: { token?: string; json?: unknown; body?: RequestInit['body']; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  let body = opts.body
  if (opts.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.json) }
  const res = await fetch(BASE + path, { method, headers, body })
  const ct = res.headers.get('content-type') ?? ''
  const data = ct.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer())
  return { status: res.status, data: data as any, headers: res.headers }
}
const sha1 = (b: Uint8Array) => new Bun.CryptoHasher('sha1').update(b).digest('hex')

// ---------- Fake clamd: INSTREAM, flags anything containing the EICAR test string ----------
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
let scans = 0, clamDown = false
const clam = createServer((sock) => {
  if (clamDown) { sock.destroy(); return }
  let buf = Buffer.alloc(0), cmd: string | null = null
  const data: Buffer[] = []
  sock.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d])
    if (cmd === null) {
      const z = buf.indexOf(0)
      if (z < 0) return
      cmd = buf.subarray(0, z).toString(); buf = buf.subarray(z + 1)
      if (cmd === 'zVERSION') { sock.end('ClamAV 1.4.1/27000/Fake\0'); return }
    }
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0)
      if (n === 0) {
        scans++
        const all = Buffer.concat(data).toString('latin1')
        sock.end(all.includes(EICAR) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0')
        return
      }
      if (buf.length < 4 + n) return
      data.push(buf.subarray(4, 4 + n)); buf = buf.subarray(4 + n)
    }
  })
  sock.on('error', () => {})
})
await new Promise<void>((r) => clam.listen(3399, '127.0.0.1', () => r()))

// Works on a fresh server (does first-run setup) or after smoke.ts (owner without MFA token: use a fresh data dir instead).
const info0 = await call('GET', '/server/info')
if (info0.data?.setupRequired) {
  const su = await call('POST', '/auth/setup', { json: { name: 'Owner', email: 'owner@family.test', password: 'correct horse battery 1' } })
  if (su.status !== 201) { console.log('setup failed', su.data); process.exit(1) }
}
const login = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1', deviceName: 'security' } })
if (login.status !== 200 || !login.data.token) { console.log('login failed (start the server on an empty data dir)', login.data); process.exit(1) }
const T = login.data.token as string

console.log('Headers')
const h = await call('GET', '/users/me', { token: T })
check('API responses are not cached', (h.headers.get('cache-control') ?? '').includes('no-store'), h.headers.get('cache-control'))
check('x-frame-options DENY', h.headers.get('x-frame-options') === 'DENY')
check('nosniff', h.headers.get('x-content-type-options') === 'nosniff')
const page = await fetch(BASE.replace(/\/api$/, '/'))
check('web page has a CSP', (page.headers.get('content-security-policy') ?? '').includes("default-src 'self'"), page.headers.get('content-security-policy'))

console.log('Upload content checks')
const shell = Buffer.from('<?php system($_GET["c"]); ?>\n<html><script>alert(1)</script></html>')
const s1 = await call('POST', '/assets', { token: T, body: shell, headers: { 'x-filename': 'cute-cat.jpg', 'content-type': 'image/jpeg' } })
check('PHP/HTML named .jpg refused (415)', s1.status === 415 && code(s1) === 'UNSUPPORTED_CONTENT', s1.data)
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
const s2 = await call('POST', '/assets', { token: T, body: svg, headers: { 'x-filename': 'logo.png' } })
check('SVG named .png refused', s2.status === 415, s2.data)
const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), Buffer.alloc(200)])
const s3 = await call('POST', '/assets', { token: T, body: elf, headers: { 'x-filename': 'movie.mp4' } })
check('Linux program named .mp4 refused', s3.status === 415, s3.data)
const hls = Buffer.from('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:10.0,\nfile:///etc/passwd\n')
const s4 = await call('POST', '/assets', { token: T, body: hls, headers: { 'x-filename': 'clip.mov' } })
check('HLS playlist trick named .mov refused', s4.status === 415, s4.data)
const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3a7' } }).jpeg().toBuffer()
const s5 = await call('POST', '/assets', { token: T, body: jpeg, headers: { 'x-filename': 'holiday.mp4' } })
check('photo named as a video refused (CONTENT_MISMATCH)', s5.status === 415 && code(s5) === 'CONTENT_MISMATCH', s5.data)
const s6 = await call('POST', '/assets', { token: T, body: Buffer.from('MZ\x90\x00'), headers: { 'x-filename': 'setup.exe' } })
check('.exe refused by name', s6.status === 415, s6.data)
const tmpLeft = await readdir(join(DATA, 'library', '.tmp')).catch(() => [])
check('refused uploads leave nothing in .tmp', tmpLeft.length === 0, tmpLeft)

console.log('Virus scanning (fake ClamAV)')
const st = await call('GET', '/admin/security', { token: T })
check('scanner reachable', st.status === 200 && st.data.scanner.reachable && st.data.scanner.version?.includes('ClamAV'), st.data)
check('library reported encrypted', st.data.filesEncrypted === true, st.data)
await call('PATCH', '/admin/settings', { token: T, json: { security: { virusScan: 'enforce' } } })
// A real JPEG with the EICAR test string hidden in a comment segment (what a "polyglot" upload looks like).
const com = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from([0, EICAR.length + 2]), Buffer.from(EICAR)])
const infected = Buffer.concat([jpeg.subarray(0, 2), com, jpeg.subarray(2)])
const before = scans
const v1 = await call('POST', '/assets', { token: T, body: infected, headers: { 'x-filename': 'innocent.jpg' } })
check('infected JPEG refused (422 VIRUS_FOUND)', v1.status === 422 && code(v1) === 'VIRUS_FOUND', v1.data)
check('scanner was asked', scans > before)
const audit = await call('GET', '/admin/audit?limit=20', { token: T })
check('virus attempt is in the audit log', JSON.stringify(audit.data).includes('upload.virus_found'), audit.status)
const clean = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#a37' } }).jpeg().toBuffer()
const v2 = await call('POST', '/assets', { token: T, body: clean, headers: { 'x-filename': 'clean.jpg' } })
check('clean JPEG accepted with scanning on', v2.status === 201, v2.data)
clamDown = true
const clean2 = await sharp({ create: { width: 81, height: 60, channels: 3, background: '#a37' } }).jpeg().toBuffer()
const v3 = await call('POST', '/assets', { token: T, body: clean2, headers: { 'x-filename': 'clean2.jpg' } })
check('scanner down + enforce: upload refused with 503', v3.status === 503 && code(v3) === 'SCAN_FAILED', v3.data)
await call('PATCH', '/admin/settings', { token: T, json: { security: { virusScan: 'warn' } } })
const v4 = await call('POST', '/assets', { token: T, body: clean2, headers: { 'x-filename': 'clean2.jpg' } })
check('scanner down + warn: upload accepted', v4.status === 201, v4.data)
clamDown = false
await call('PATCH', '/admin/settings', { token: T, json: { security: { virusScan: 'enforce' } } })

console.log('Resumable upload')
// ~3.5 MB PNG of noise: 4 encryption chunks.
const noise = Buffer.alloc(1100 * 1100 * 3)
for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24
const big = await sharp(noise, { raw: { width: 1100, height: 1100, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer()
const MiB = 1024 * 1024
const start = await call('POST', '/uploads', { token: T, json: { filename: 'noise.png', size: big.length, modifiedMs: Date.parse('2023-02-03T10:00:00Z'), tzOffsetMin: 60 } })
check('start upload', start.status === 201 && start.data.offset === 0 && start.data.chunkSize === MiB, start.data)
const uid = start.data.id
const put = (offset: number, bytes: Uint8Array) => call('PUT', `/uploads/${uid}?offset=${offset}`, { token: T, body: bytes, headers: { 'content-type': 'application/octet-stream' } })
const p1 = await put(0, big.subarray(0, MiB))
check('piece 1 stored', p1.status === 200 && p1.data.offset === MiB, p1.data)
const wrong = await put(0, big.subarray(0, MiB))
check('wrong offset -> 409 with the right one', wrong.status === 409 && wrong.data.error?.details?.offset === MiB, wrong.data)
const p2 = await put(MiB, big.subarray(MiB, MiB + MiB + MiB / 2))
check('cut-off piece keeps whole chunks only', p2.status === 200 && p2.data.offset === 2 * MiB, p2.data)
const g = await call('GET', `/uploads/${uid}`, { token: T })
check('resume point reported', g.data.offset === 2 * MiB && g.data.complete === false, g.data)
const early = await call('POST', `/uploads/${uid}/finish`, { token: T })
check('finish before all bytes -> 409', early.status === 409 && code(early) === 'INCOMPLETE', early.data)
const p3 = await put(2 * MiB, big.subarray(2 * MiB))
check('last piece completes it', p3.status === 200 && p3.data.complete === true, p3.data)
const too = await put(big.length, Buffer.from('extra'))
check('bytes past the declared size refused', too.status === 400 || too.status === 409, too.data)
const fin = await call('POST', `/uploads/${uid}/finish`, { token: T })
check('finish -> 201', fin.status === 201 && fin.data.id && fin.data.duplicate === false, fin.data)
const gone = await call('GET', `/uploads/${uid}`, { token: T })
check('upload session removed after finish', gone.status === 404, gone.status)
let a: any
for (let i = 0; i < 60; i++) {
  a = (await call('GET', `/assets/${fin.data.id}`, { token: T })).data
  if (a.status !== 'processing') break
  await Bun.sleep(250)
}
check('resumed upload processed', a.status === 'ready' && a.width === 1100, a)
const dl = await call('GET', `/assets/${fin.data.id}/original`, { token: T })
check('download is byte-identical to what was sent', dl.status === 200 && sha1(dl.data) === sha1(big), { status: dl.status, len: dl.data.length })
const rng = await call('GET', `/assets/${fin.data.id}/original`, { token: T, headers: { range: `bytes=${MiB - 10}-${MiB + 9}` } })
check('Range across a chunk boundary', rng.status === 206 && Buffer.from(rng.data).equals(big.subarray(MiB - 10, MiB + 10)), rng.status)
const again = await call('POST', '/uploads', { token: T, json: { filename: 'noise-again.png', size: big.length } })
const pa = await call('PUT', `/uploads/${again.data.id}?offset=0`, { token: T, body: big, headers: { 'content-type': 'application/octet-stream' } })
const fa = await call('POST', `/uploads/${again.data.id}/finish`, { token: T })
check('same file again -> duplicate', pa.status === 200 && fa.status === 200 && fa.data.duplicate === true && fa.data.id === fin.data.id, fa.data)
const cancel = await call('POST', '/uploads', { token: T, json: { filename: 'x.jpg', size: 10 } })
const del = await call('DELETE', `/uploads/${cancel.data.id}`, { token: T })
check('cancel upload', del.status === 200)
const badStart = await call('POST', '/uploads', { token: T, json: { filename: 'evil.html', size: 10 } })
check('resumable upload of .html refused at start', badStart.status === 415, badStart.data)

console.log('On disk')
async function walk(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...(await walk(p))); else out.push(p)
  }
  return out
}
const files = (await walk(join(DATA, 'library'))).filter((p) => !p.endsWith('.photox-vault.json'))
let plain = 0, leaks = 0
const pngSig = big.subarray(0, 64)
for (const f of files) {
  const b = await readFile(f)
  if (b.subarray(0, 4).toString() !== 'PXE1') plain++
  if (b.includes(pngSig) || b.includes(Buffer.from('SmokeCam'))) leaks++
}
check(`every stored file is encrypted (${files.length} files)`, files.length >= 6 && plain === 0, plain)
check('no plaintext photo bytes or EXIF anywhere in the library', leaks === 0, leaks)
const originals = files.filter((f) => f.includes('originals'))
check('stored names reveal nothing (no extension, no original name)', originals.every((f) => !/\.\w{2,4}$/.test(f) && !/beach|noise/.test(f)), originals.slice(0, 3))

console.log('Tampering')
const thumbFile = files.find((f) => f.endsWith('-thumb.webp'))!
const orig = await readFile(thumbFile)
const flipped = Buffer.from(orig); flipped[flipped.length - 20] ^= 0x01
await writeFile(thumbFile, flipped)
const tid = thumbFile.match(/([0-9a-f-]{36})-thumb\.webp$/)![1]
const tr = await call('GET', `/assets/${tid}/thumbnail`, { token: T })
check('a changed byte on disk is detected, never served', tr.status >= 500 || (tr.status === 200 && tr.data.length === 0), tr.status)
await writeFile(thumbFile, orig)
const tr2 = await call('GET', `/assets/${tid}/thumbnail`, { token: T })
check('restored file serves again', tr2.status === 200, tr2.status)

console.log('Vault lock / unlock')
const lock = await call('POST', '/vault/lock', { token: T })
check('admin can lock the server', lock.status === 200, lock.data)
const sealed = await call('GET', '/users/me', { token: T })
check('while sealed the API answers 503 VAULT_SEALED', sealed.status === 503 && code(sealed) === 'VAULT_SEALED', sealed.data)
const sealedThumb = await call('GET', `/assets/${tid}/thumbnail`, { token: T })
check('while sealed no photo is served', sealedThumb.status === 503, sealedThumb.status)
const vs = await call('GET', '/vault/status')
check('status says sealed', vs.data.state === 'sealed', vs.data)
const si = await call('GET', '/server/info')
check('server info works while sealed', si.status === 200 && si.data.vaultState === 'sealed', si.data)
const w1 = await call('POST', '/vault/unlock', { json: { secret: 'not the passphrase' } })
check('wrong passphrase refused', w1.status === 403 && code(w1) === 'WRONG_PASSPHRASE', w1.data)
const setupAgain = await call('POST', '/vault/setup', { json: { passphrase: 'attacker passphrase', setupCode: 'x' } })
check('cannot set up a new vault over the old one', setupAgain.status === 409, setupAgain.data)
const ok = await call('POST', '/vault/unlock', { json: { secret: PASS } })
check('right passphrase unlocks', ok.status === 200 && ok.data.state === 'unlocked', ok.data)
const back = await call('GET', '/users/me', { token: T })
check('sessions work again after unlock', back.status === 200, back.status)
const tr3 = await call('GET', `/assets/${tid}/thumbnail`, { token: T })
check('photos serve again after unlock', tr3.status === 200, tr3.status)
const slots = await call('GET', '/vault/slots', { token: T })
check('vault keys listed (passphrase + recovery)', slots.status === 200 && slots.data.slots.some((s: any) => s.kind === 'recovery'), slots.data)
const add = await call('POST', '/vault/slots', { token: T, json: { passphrase: 'second family passphrase', label: 'Partner', current: 'wrong wrong wrong' } })
check('adding a key needs a current passphrase', add.status === 403 || add.status === 429, add.data)

clam.close()
console.log(`\n${pass} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
