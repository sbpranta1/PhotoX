/**
 * Unit checks for the encrypted file format, resumable staging, the vault and file-type sniffing.
 * Uses its own throwaway data folder, so it never touches server/data. Run: bun scripts/unit-crypto.ts
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { open, readFile, stat, truncate, writeFile } from 'node:fs/promises'

const dir = mkdtempSync(join(tmpdir(), 'photox-crypto-'))
process.env.PHOTOX_DATA_DIR = dir
process.env.NODE_ENV = 'test'

const vault = await import('../src/lib/vault')
const cf = await import('../src/lib/cryptfile')
const { sniff } = await import('../src/media/sniff')
const { urlInputArgs } = await import('../src/media/video')

let pass = 0, failN = 0
function t(name: string, ok: boolean, info?: unknown) {
  if (ok) { pass++; console.log(`  ok   ${name}`) } else { failN++; console.log(`  FAIL ${name}`, info ?? '') }
}
async function throws(fn: () => Promise<unknown>, cls?: Function) {
  try { await fn(); return false } catch (e) { return cls ? e instanceof cls : true }
}
const MB = 1024 * 1024
const rand = (n: number) => { const b = Buffer.allocUnsafe(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536))); return b }
const f = (name: string) => join(dir, name)

try {
  // --- vault
  t('fresh vault is uninitialized', vault.state() === 'uninitialized', vault.state())
  t('subkey refused before setup', await throws(async () => vault.subkey('files')))
  const setup = await vault.setup('unit test passphrase one')
  t('setup unlocks', vault.state() === 'unlocked', vault.state())
  t('recovery key looks right', vault.looksLikeRecoveryKey(setup.recoveryKey), setup.recoveryKey)
  t('short passphrase refused', await throws(() => vault.addPassphrase('short', 'x')))

  // --- encrypted files
  const sizes = [0, 1, cf.CHUNK_SIZE - 1, cf.CHUNK_SIZE, cf.CHUNK_SIZE + 1, 3 * cf.CHUNK_SIZE + 12345]
  for (const n of sizes) {
    const data = rand(n)
    await cf.writeEncrypted(f(`rt${n}`), data)
    const back = await cf.readEncrypted(f(`rt${n}`))
    const st = await stat(f(`rt${n}`))
    t(`roundtrip ${n} bytes`, back.equals(data) && st.size === cf.encryptedSize(n), { got: back.length, disk: st.size })
  }
  const big = rand(3 * cf.CHUNK_SIZE + 12345)
  await cf.writeEncrypted(f('big'), big)
  const disk = await readFile(f('big'))
  t('starts with PXE1 magic', disk.subarray(0, 4).equals(cf.MAGIC))
  t('plaintext does not appear on disk', disk.indexOf(big.subarray(5000, 5064)) === -1)
  t('isEncrypted true for PXE1', await cf.isEncrypted(f('big')))
  await writeFile(f('plain.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))
  t('isEncrypted false for a plain file', !(await cf.isEncrypted(f('plain.jpg'))))
  t('plainSizeOf', (await cf.plainSizeOf(f('big'))) === big.length)
  t('plainSizeOf null for a plain file', (await cf.plainSizeOf(f('plain.jpg'))) === null)

  // ranges
  const ef = await cf.openEncrypted(f('big'))
  const ranges: [number, number][] = [[0, 10], [cf.CHUNK_SIZE - 5, cf.CHUNK_SIZE + 5], [2 * cf.CHUNK_SIZE + 7, big.length], [big.length - 1, big.length], [100, 100]]
  for (const [a, b] of ranges) {
    const got = await ef.read(a, b)
    t(`read range ${a}-${b}`, got.equals(big.subarray(a, b)), got.length)
  }
  const sr = Buffer.from(await new Response(ef.stream(cf.CHUNK_SIZE - 3, 2 * cf.CHUNK_SIZE + 2)).arrayBuffer())
  t('stream range across chunks (inclusive end)', sr.equals(big.subarray(cf.CHUNK_SIZE - 3, 2 * cf.CHUNK_SIZE + 3)), sr.length)
  const all = Buffer.from(await new Response((await cf.openEncrypted(f('big'))).stream()).arrayBuffer())
  t('full stream', all.equals(big))
  await ef.close()

  // streaming writer with sha1
  const ws = await cf.writeEncryptedStream(f('ws'), (async function* () { for (let o = 0; o < big.length; o += 300_001) yield big.subarray(o, o + 300_001) })(), { sha1: true })
  const sha = new Bun.CryptoHasher('sha1').update(big).digest('hex')
  t('stream writer: size and sha1', ws.size === big.length && ws.sha1 === sha, ws)
  t('stream writer: content', (await cf.readEncrypted(f('ws'))).equals(big))

  // tampering
  const copy = async (name: string) => { await writeFile(f(name), disk); return f(name) }
  const flip = async (path: string, pos: number) => { const fh = await open(path, 'r+'); const b = Buffer.alloc(1); await fh.read(b, 0, 1, pos); b[0] ^= 1; await fh.write(b, 0, 1, pos); await fh.close() }
  const p1 = await copy('t-body'); await flip(p1, cf.HEADER_SIZE + cf.CHUNK_SIZE + 16 + 100)
  t('flipped bit in chunk 1 is detected', await throws(() => cf.readEncrypted(p1), cf.CryptFileError))
  const ok0 = await cf.openEncrypted(p1)
  t('untouched chunk 0 still reads', (await ok0.read(0, 1000)).equals(big.subarray(0, 1000)))
  await ok0.close()
  const p2 = await copy('t-size'); await flip(p2, 19)
  t('changed size in header is detected', await throws(() => cf.openEncrypted(p2), cf.CryptFileError))
  const p3 = await copy('t-key'); await flip(p3, 50)
  t('changed wrapped key is detected', await throws(() => cf.openEncrypted(p3), cf.CryptFileError))
  const p4 = await copy('t-trunc'); await truncate(p4, disk.length - 1)
  t('truncated file is refused', await throws(() => cf.openEncrypted(p4), cf.CryptFileError))
  const p5 = await copy('t-pad'); await writeFile(p5, Buffer.concat([disk, Buffer.alloc(16)]))
  t('padded file is refused', await throws(() => cf.openEncrypted(p5), cf.CryptFileError))
  const p6 = await copy('t-cut')
  const lastChunk = cf.HEADER_SIZE + 3 * (cf.CHUNK_SIZE + 16)
  await writeFile(p6, Buffer.concat([disk.subarray(0, cf.HEADER_SIZE + 2 * (cf.CHUNK_SIZE + 16)), disk.subarray(lastChunk)]))
  t('dropping a middle chunk is detected', await throws(() => cf.readEncrypted(p6), cf.CryptFileError))
  const p7 = await copy('t-swap')
  const c0 = disk.subarray(cf.HEADER_SIZE, cf.HEADER_SIZE + cf.CHUNK_SIZE + 16), c1 = disk.subarray(cf.HEADER_SIZE + cf.CHUNK_SIZE + 16, cf.HEADER_SIZE + 2 * (cf.CHUNK_SIZE + 16))
  await writeFile(p7, Buffer.concat([disk.subarray(0, cf.HEADER_SIZE), c1, c0, disk.subarray(cf.HEADER_SIZE + 2 * (cf.CHUNK_SIZE + 16))]))
  t('swapped chunks are detected', await throws(() => cf.readEncrypted(p7), cf.CryptFileError))
  t('a plain file is not accepted as encrypted', await throws(() => cf.openEncrypted(f('plain.jpg')), cf.CryptFileError))

  // --- resumable staging
  const total = 2 * cf.CHUNK_SIZE + 777
  const up = rand(total)
  await cf.createStaging(f('stage'), total)
  t('new staging offset is 0', (await cf.stagingOffset(f('stage'))) === 0)
  const piece = (a: number, b: number) => new Blob([up.subarray(a, b)]).stream()
  const o1 = await cf.appendStaging(f('stage'), 0, piece(0, cf.CHUNK_SIZE + 500))
  t('append keeps only whole chunks', o1 === cf.CHUNK_SIZE, o1)
  t('offset after a partial piece', (await cf.stagingOffset(f('stage'))) === cf.CHUNK_SIZE)
  t('unaligned offset refused', await throws(() => cf.appendStaging(f('stage'), 100, piece(100, 200)), cf.CryptFileError))
  // simulate a torn write: a few stray bytes after the last whole chunk
  const fh = await open(f('stage'), 'a'); await fh.write(Buffer.alloc(1000, 7)); await fh.close()
  t('torn trailing chunk is trimmed', (await cf.stagingOffset(f('stage'))) === cf.CHUNK_SIZE)
  const hdr = async (path: string) => (await readFile(path)).subarray(0, cf.HEADER_SIZE)
  t('trimming bumps the rewrite counter (fresh nonces for the resent chunk)', (await hdr(f('stage'))).readUInt8(5) === 1)
  t('an intact staging file is left alone', (await cf.stagingOffset(f('stage'))) === cf.CHUNK_SIZE && (await hdr(f('stage'))).readUInt8(5) === 1)
  const o2 = await cf.appendStaging(f('stage'), cf.CHUNK_SIZE, piece(cf.CHUNK_SIZE, total))
  t('final piece completes the file', o2 === total, o2)
  t('staged file decrypts to the upload', (await cf.readEncrypted(f('stage'))).equals(up))
  // a "whole" last chunk that was only partly written (crash) is dropped and resent under a new attempt
  const total3 = 3 * cf.CHUNK_SIZE + 10
  const up3 = rand(total3)
  const piece3 = (a: number, b: number) => new Blob([up3.subarray(a, b)]).stream()
  await cf.createStaging(f('stage3'), total3)
  await cf.appendStaging(f('stage3'), 0, piece3(0, 2 * cf.CHUNK_SIZE))
  const raw3 = await readFile(f('stage3'))
  const firstChunk1 = Buffer.from(raw3.subarray(cf.HEADER_SIZE + cf.CHUNK_SIZE + 16, cf.HEADER_SIZE + cf.CHUNK_SIZE + 16 + 64))
  raw3[raw3.length - 5] ^= 0xff
  await writeFile(f('stage3'), raw3)
  t('a damaged last chunk is dropped on resume', (await cf.stagingOffset(f('stage3'))) === cf.CHUNK_SIZE)
  await cf.appendStaging(f('stage3'), cf.CHUNK_SIZE, piece3(cf.CHUNK_SIZE, total3))
  const again1 = (await readFile(f('stage3'))).subarray(cf.HEADER_SIZE + cf.CHUNK_SIZE + 16, cf.HEADER_SIZE + cf.CHUNK_SIZE + 16 + 64)
  t('the resent chunk is sealed under a different nonce', !again1.equals(firstChunk1))
  t('mixed-attempt staged file decrypts to the upload', (await cf.readEncrypted(f('stage3'))).equals(up3))
  const fr = await cf.openEncrypted(f('stage3'))
  t('random access across attempts works', (await fr.read(cf.CHUNK_SIZE - 5, cf.CHUNK_SIZE + 5)).equals(up3.subarray(cf.CHUNK_SIZE - 5, cf.CHUNK_SIZE + 5)))
  await fr.close()
  await cf.createStaging(f('stage2'), 1000)
  t('more data than declared is refused', await throws(() => cf.appendStaging(f('stage2'), 0, piece(0, 2000)), cf.CryptFileError))

  // --- locking
  await vault.lock()
  t('locked: reading refused', await throws(() => cf.readEncrypted(f('big'))))
  t('locked: writing refused', await throws(() => cf.writeEncrypted(f('locked'), Buffer.from('x'))))
  t('wrong passphrase does not unlock', !(await vault.unlock('not the right passphrase')).ok && vault.state() === 'sealed')
  vault.resetBrake()
  t('recovery key unlocks', (await vault.unlock(setup.recoveryKey)).ok && vault.state() === 'unlocked')
  t('files readable again after unlock', (await cf.readEncrypted(f('big'))).equals(big))
  await vault.lock()
  vault.resetBrake()
  t('passphrase unlocks', (await vault.unlock('unit test passphrase one')).ok)

  // --- sniffing
  const ftyp = (major: string, ...compat: string[]) => { const b = Buffer.alloc(16 + 4 * compat.length); b.writeUInt32BE(b.length, 0); b.write('ftyp', 4); b.write(major, 8); compat.forEach((c, i) => b.write(c, 16 + 4 * i)); return b }
  const S = (b: Uint8Array, name = '') => sniff(b, name)?.mime ?? null
  t('JPEG', S(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0])) === 'image/jpeg')
  t('PNG', S(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])) === 'image/png')
  t('HEIC', S(ftyp('heic', 'mif1')) === 'image/heic')
  t('MP4', S(ftyp('isom', 'mp41')) === 'video/mp4')
  t('MOV', S(ftyp('qt  ')) === 'video/quicktime')
  t('WebM', S(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('....webm....')])) === 'video/webm')
  t('HTML named .jpg refused', S(Buffer.from('<html><script>alert(1)</script>'), 'cat.jpg') === null)
  t('PHP named .jpg refused', S(Buffer.from('<?php system($_GET[1]); ?>'), 'cat.jpg') === null)
  t('SVG refused', S(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="x()">'), 'a.svg') === null)
  t('Windows program refused', S(Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]), 'a.jpg') === null)
  t('ELF program refused', S(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])) === null)
  t('ZIP refused', S(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0])) === null)
  t('PDF refused', S(Buffer.from('%PDF-1.7\n')) === null)
  t('HLS playlist refused', S(Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\nfile:///etc/passwd\n'), 'a.mp4') === null)
  t('JPEG header with PHP after it is still a JPEG (stored encrypted, never executed)', S(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<?php ?>')])) === 'image/jpeg')
  t('unknown ftyp brand refused', S(ftyp('zzzz')) === null)
  t('too short refused', S(Buffer.from([0xff, 0xd8])) === null)

  // --- ffmpeg input options
  const args = urlInputArgs('mov')
  t('ffmpeg only allows http and tcp', args.join(' ').includes('-protocol_whitelist http,tcp'), args)
  t('ffmpeg container is forced', args.join(' ').endsWith('-f mov'), args)
  t('no container: no -f', !urlInputArgs().includes('-f'), urlInputArgs())
} finally {
  try { await vault.lock() } catch {}
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${failN} failed`)
process.exit(failN ? 1 : 0)
