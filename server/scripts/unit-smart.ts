// Unit tests for Smart search maths (no model download, no database). Run: bun scripts/unit-smart.ts
// With PHOTOX_SMART_VOCAB_DIR pointing at a folder holding the real vocab.json and merges.txt, the
// tokenizer is also checked against ids from the reference CLIP tokenizer.
process.env.PHOTOX_DATA_DIR ??= `${process.env.TEMP ?? '/tmp'}/photox-unit`
import sharp from 'sharp'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ClipTokenizer, cleanText, CONTEXT, EOT, SOT } from '../src/media/smart/tokenizer'
import { DIM, dequantise, groupPairs, l2normalise, pack, quantise, similarPairs, unpack, VectorIndex } from '../src/media/smart/vectors'
import { pixelValues, prompts, testSmartEngine, IMAGE_SIZE } from '../src/media/smart/engine'
import { indexable, looksLikeName, mergeLookAlikes, rankRows, smartCuts } from '../src/media/smart'
import { SMART_MODELS } from '../src/media/smart/models'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s }

// Seeded random unit vectors, plus "near copies" of them.
let seed = 7
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd())
const common = l2normalise(Float32Array.from({ length: DIM }, gauss))
/** Like CLIP: every vector shares a common direction, so unrelated pairs sit around 0.5. */
const randomVec = () => l2normalise(Float32Array.from({ length: DIM }, (_, i) => gauss() / Math.sqrt(DIM) + common[i]! * 0.7))
const nearCopy = (v: Float32Array, noise: number) => l2normalise(Float32Array.from(v, (x) => x + gauss() * noise / Math.sqrt(DIM)))

// --- tokenizer
{
  t('text is cleaned: lower case, single spaces, html entities', cleanText('  Dog&amp;  CAT\n') === 'dog& cat', cleanText('  Dog&amp;  CAT\n'))
  // A miniature vocabulary: enough to see the merge order and the end-of-word marker at work.
  const vocab: Record<string, number> = { 'c': 1, 'a': 2, 't': 3, 'ca': 4, 'cat</w>': 5, 't</w>': 6, 'a</w>': 7, 'at</w>': 8, '<|startoftext|>': SOT, '<|endoftext|>': EOT }
  const tok = new ClipTokenizer(vocab, '#version: 0.2\nc a\na t</w>\nca t</w>\n')
  const { ids, length } = tok.tokenize('cat')
  t('a word merges in merges.txt order into one token', ids.slice(0, 3).join() === `${SOT},5,${EOT}` && length === 3, ids.slice(0, 4))
  t('every sequence is padded to 77', ids.length === CONTEXT)
  t('a long text is cut, still ending in end-of-text', (() => { const r = tok.tokenize('cat '.repeat(200)); return r.ids.length === CONTEXT && r.ids[CONTEXT - 1] === EOT })())
  const dir = process.env.PHOTOX_SMART_VOCAB_DIR
  if (dir && existsSync(join(dir, 'vocab.json'))) {
    const real = new ClipTokenizer(JSON.parse(readFileSync(join(dir, 'vocab.json'), 'utf8')), readFileSync(join(dir, 'merges.txt'), 'utf8'))
    // Reference ids from the Hugging Face CLIPTokenizer for openai/clip-vit-base-patch32.
    t('real vocabulary: "a photo of a cat" matches the reference tokenizer', real.tokenize('a photo of a cat').ids.slice(0, 7).join() === '49406,320,1125,539,320,2368,49407', real.tokenize('a photo of a cat').ids.slice(0, 8))
    t('real vocabulary: "Screenshots" is lower-cased first', real.tokenize('Screenshots').ids.join() === real.tokenize('screenshots').ids.join())
  } else console.log('SKIP  real-vocabulary tokenizer checks (set PHOTOX_SMART_VOCAB_DIR)')
}

// --- prompts
{
  t('a bare word is also asked as "a photo of ..."', prompts('beach').join('|') === 'beach|a photo of beach')
  t('a phrase that already says "a photo" is left alone', prompts('a photo of my dog').join('|') === 'a photo of my dog')
  t('a long phrase is used as it is', prompts('kids playing football in the park').length === 1)
  t('blank text asks nothing', prompts('   ').length === 0)
}

// --- which searches go to the model
{
  t('file names and years stay with the word search', ['IMG_1234', '2019', 'DSC00042.jpg', 'PXL_20240101_120000'].every(looksLikeName))
  t('descriptions go to the model', !['beach', 'food', 'screenshots', 'dog in the snow', '4x4 on a beach'].some(looksLikeName))
}

// --- quantising and packing
{
  const v = randomVec()
  const q = quantise(v)
  t('int8 storage keeps the direction (cosine > 0.998)', dot(v, l2normalise(dequantise(q))) > 0.998, dot(v, l2normalise(dequantise(q))))
  const b = pack(q)
  t('a packed vector is 4 + 512 bytes', b.length === 4 + DIM, b.length)
  const back = unpack(b)
  t('pack/unpack round-trips (scale as a 32-bit float)', back.scale === Math.fround(q.scale) && back.q.every((x, i) => x === q.q[i]))
  t('a zero vector does not blow up', (() => { const z = quantise(new Float32Array(DIM)); return Number.isFinite(z.scale) && dequantise(z).every((x) => x === 0) })())
}

// --- the index
{
  const ix = new VectorIndex()
  const a = randomVec(), b = randomVec()
  ix.set('a', 'u1', quantise(a)); ix.set('b', 'u2', quantise(b))
  t('rows are found by id', ix.row('a') === 0 && ix.row('b') === 1 && ix.has('a') && !ix.has('c'))
  t('score matches a plain dot product', Math.abs(ix.score(a, 0) - 1) < 0.01 && Math.abs(ix.score(a, 1) - dot(a, b)) < 0.01, [ix.score(a, 0), ix.score(a, 1), dot(a, b)])
  t('pair matches a plain dot product', Math.abs(ix.pair(0, 1) - dot(a, b)) < 0.01)
  const v0 = ix.version
  ix.set('a', 'u1', quantise(b))
  t('setting an id again overwrites in place', ix.size === 2 && ix.row('a') === 0 && Math.abs(ix.pair(0, 1) - 1) < 0.01)
  t('and bumps the version', ix.version > v0)
  for (let i = 0; i < 3000; i++) ix.set(`x${i}`, 'u1', quantise(randomVec()))
  t('the index grows past its first block', ix.size === 3002 && ix.row('x2999') === 3001)
}

// --- ranking a search
{
  // After the neutral lean is taken off (see media/smart), unrelated photos score around zero and real
  // matches clearly above it; plain random directions behave the same way.
  const ix = new VectorIndex()
  const pure = () => l2normalise(Float32Array.from({ length: DIM }, gauss))
  const d = pure()
  for (let i = 0; i < 200; i++) ix.set(`n${i}`, 'me', quantise(pure()))
  for (let i = 0; i < 5; i++) ix.set(`hit${i}`, 'me', quantise(l2normalise(Float32Array.from(pure(), (x, k) => x + d[k]! * (0.3 + i * 0.05)))))
  ix.set('other', 'someone-else', quantise(l2normalise(Float32Array.from(pure(), (x, k) => x + d[k]! * 0.8))))
  const hits = rankRows(ix, d, new Set(['me']), { min: 0.02 })
  t('a search finds the planted matches', ['hit0', 'hit1', 'hit2', 'hit3', 'hit4'].every((id) => hits.some((h) => h.id === id)), hits.slice(0, 8))
  t('best first', hits.every((h, i) => i === 0 || hits[i - 1]!.score >= h.score))
  t('the strongest planted match is on top', hits[0]?.id === 'hit4', hits[0])
  t('and only a handful of others come along', hits.length <= 15, hits.length)
  t("nobody else's photos are scored", !hits.some((h) => h.id === 'other'))
  t('with nothing above the cut there are no matches', rankRows(ix, d, new Set(['me']), { min: 5 }).length === 0)
  const rel = rankRows(ix, d, new Set(['me']), { min: 0.0, relative: 0.9 })
  t('the relative cut drops the weak tail', rel.length < hits.length && rel.every((h) => h.score >= rel[0]!.score * 0.9), rel.length)
}

// --- look-alike pairs
{
  const ix = new VectorIndex()
  const base: Float32Array[] = []
  for (let i = 0; i < 600; i++) { const v = randomVec(); base.push(v); ix.set(`p${i}`, 'u', quantise(v)) }
  // Copies of a few photos, far apart in the time order, and a burst right after one of them.
  const planted: [number, number][] = []
  for (const k of [3, 150, 333, 501]) { ix.set(`copy${k}`, 'u', quantise(nearCopy(base[k]!, 0.25))); planted.push([k, ix.size - 1]) }
  const rows = Array.from({ length: ix.size }, (_, i) => i)
  const pairs = similarPairs(ix, rows, { min: 0.95 })
  const found = (a: number, b: number) => pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a))
  t('copies far apart in time are found by hashing', planted.every(([a, b]) => found(a, b)), { planted, pairs: pairs.length })
  t('unrelated photos are not paired', pairs.every(([, , s]) => s >= 0.95) && pairs.length <= planted.length + 2, pairs.length)
  t('neighbours in time are compared directly', similarPairs(ix, [3, 600], { min: 0.9, order: [3, 600] }).length === 1)
  const groups = groupPairs([[0, 1, 1], [1, 2, 1], [5, 6, 1]])
  t('pairs join into connected groups', groups.length === 2 && groups[0]!.join() === '0,1,2' && groups[1]!.join() === '5,6', groups)
}

// --- merging hash groups and vector pairs
{
  // 0-1 a hash group; 1-2 alike by vector; 3..9 a chain where each is only like the next.
  const sims = new Map<string, number>()
  const set = (a: number, b: number, s: number) => { sims.set(`${a},${b}`, s); sims.set(`${b},${a}`, s) }
  set(1, 2, 0.97); set(0, 2, 0.96); set(0, 1, 0.98)
  for (let i = 3; i < 9; i++) set(i, i + 1, 0.95)
  const sim = (a: number, b: number) => sims.get(`${a},${b}`) ?? 0.7
  const pairs: [number, number, number][] = [[1, 2, 0.97], ...Array.from({ length: 6 }, (_, k) => [k + 3, k + 4, 0.95] as [number, number, number])]
  const groups = mergeLookAlikes(10, [[0, 1]], pairs, sim)
  t('a vector pair joins a hash group', groups.some((g) => [0, 1, 2].every((x) => g.includes(x))), groups)
  t('a chain of "a bit like the last one" does not become one big group', groups.every((g) => g.length <= 3), groups)
  t('a group never grows past the cap', mergeLookAlikes(100, [], Array.from({ length: 99 }, (_, i) => [0, i + 1, 0.99] as [number, number, number]), () => 0.99, 0.04, 60)[0]!.length === 60)
  t('hash groups alone pass straight through', mergeLookAlikes(4, [[0, 3]], [], sim).map((g) => g.join()).join('|') === '0,3')
}

// --- strictness levels
{
  const [strict, normal, loose] = [smartCuts(2), smartCuts(5), smartCuts(9)]
  t('stricter levels need closer vectors', strict.copy > normal.copy && normal.copy > loose.copy)
  t('the strictest level has no burst rule', strict.burst === null)
  t('looser levels allow bursts over a longer time', (normal.burst ?? 0) > (loose.burst ?? 0) && normal.burstMinutes < loose.burstMinutes)
}

// --- what gets indexed
{
  const ok = { isLocked: false, isLiveMotion: false, deletedAt: null, status: 'ready' as const }
  t('a normal photo is indexed', indexable(ok))
  t('the Locked folder never is', !indexable({ ...ok, isLocked: true }))
  t('nor the video half of a Live Photo', !indexable({ ...ok, isLiveMotion: true }))
  t('nor anything in the trash', !indexable({ ...ok, deletedAt: new Date() }))
  t('nor anything still processing', !indexable({ ...ok, status: 'processing' as any }))
}

// --- preprocessing and the stand-in engine
{
  const solid = (r: number, g: number, b: number, w = 300, h = 200) => sharp({ create: { width: w, height: h, channels: 3, background: { r, g, b } } }).png().toBuffer()
  const px = await pixelValues(await solid(255, 0, 0))
  t('pixels come out as 3x224x224 floats', px.length === 3 * IMAGE_SIZE * IMAGE_SIZE)
  t('normalised with the CLIP mean and spread', Math.abs(px[0]! - (1 - 0.48145466) / 0.26862954) < 1e-3 && Math.abs(px[IMAGE_SIZE * IMAGE_SIZE]! - (0 - 0.4578275) / 0.26130258) < 1e-3, [px[0], px[IMAGE_SIZE * IMAGE_SIZE]])
  const e = testSmartEngine()
  const [red, red2, green] = await Promise.all([e.embedImage(await solid(220, 30, 30)), e.embedImage(await solid(200, 40, 40, 640, 480)), e.embedImage(await solid(30, 200, 30))])
  const qRed = await e.embedText('something red')
  t('the stand-in puts the same colour close together', dot(red, red2) > 0.98 && dot(red, green) < 0.9, [dot(red, red2), dot(red, green)])
  t('and finds red photos with "red"', dot(qRed, red) > dot(qRed, green))
}

// --- model list
{
  t('four model files, each pinned by size and SHA-256', SMART_MODELS.length === 4 && SMART_MODELS.every((m) => /^[0-9a-f]{64}$/.test(m.sha256) && m.bytes > 0 && m.url.includes('/resolve/')))
  t('every file carries its licence and source', SMART_MODELS.every((m) => m.licence && m.source.startsWith('https://')))
}

console.log(`\n${pass} passed, ${failN} failed`)
process.exit(failN ? 1 : 0)
