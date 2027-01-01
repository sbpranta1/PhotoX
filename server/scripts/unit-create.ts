// Unit tests for the Create tab (collages, movies, animations, cinematic photos, remixes). No database and
// no model download: the AI parts use the stand-in engine. When ffmpeg is on PATH, every video kind is
// really rendered once and checked with ffprobe. Run: bun scripts/unit-create.ts
process.env.PHOTOX_DATA_DIR ??= `${process.env.TEMP ?? '/tmp'}/photox-unit`
process.env.PHOTOX_CREATE_ENGINE = 'fake'
import sharp from 'sharp'
import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { COLLAGE_TEMPLATES, GUTTER, cellRects, collageTemplate, renderCollage, templatesFor } from '../src/media/create/collage'
import { MOVIE, movieSize, planMovie, renderMovie, slideView } from '../src/media/create/movie'
import { boomerang, bestShift, renderAnimation } from '../src/media/create/animation'
import { CINEMATIC, cinematicSize, renderCinematic } from '../src/media/create/cinematic'
import { dateRange, evenly, findBursts, phashDistance, pickBestShots, type ShotItem } from '../src/media/create/suggest'
import { encodeArgs } from '../src/media/create/encode'
import { STYLES, applyStyle, styleSize, styleSpec } from '../src/media/create/styles'
import { depthInputSize, estimateDepth, stylise, usingTestCreateEngine } from '../src/media/create/engine'
import { SAMPLE_RATE, synthMusic, wavBytes } from '../src/media/create/music'
import { CREATE_MODELS } from '../src/media/create/models'
import { creationName } from '../src/media/create'
import type { Rgb } from '../src/media/create/raster'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}
const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

// ---------- collage layouts ----------
{
  t('2 to 9 photos each have at least 3 layouts', [2, 3, 4, 5, 6, 7, 8, 9].every((n) => templatesFor(n).length >= 3))
  t('template ids are unique', new Set(COLLAGE_TEMPLATES.map((x) => x.id)).size === COLLAGE_TEMPLATES.length)
  t('every layout has one cell per photo', COLLAGE_TEMPLATES.every((x) => x.cells.length === x.count))
  const area = (x: (typeof COLLAGE_TEMPLATES)[number]) => x.cells.reduce((s, c) => s + c.w * c.h, 0)
  t('cells cover the whole square', COLLAGE_TEMPLATES.every((x) => close(area(x), 1, 2e-3)), COLLAGE_TEMPLATES.map((x) => [x.id, area(x)]))
  t('cells stay inside the square', COLLAGE_TEMPLATES.every((x) => x.cells.every((c) => c.x >= 0 && c.y >= 0 && c.x + c.w <= 1.0001 && c.y + c.h <= 1.0001)))
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  t('cells never overlap', COLLAGE_TEMPLATES.every((x) => x.cells.every((a, i) => x.cells.every((b, j) => i === j || overlap(a, b) < 1e-6))))
  t('unknown template id falls back to the first for the count', collageTemplate('nope', 4)?.id === '4-1' && collageTemplate('4-2', 4)?.id === '4-2')
  t('a template for another count is not used', collageTemplate('4-2', 3)?.id === '3-1')
  t('no layout for 1 or 10 photos', collageTemplate(undefined, 1) === null && collageTemplate(undefined, 10) === null)
  const r = cellRects(collageTemplate('2-1', 2)!, 1000)
  const g = Math.round(GUTTER * 1000)
  t('side-by-side cells: outer gutters and one shared gutter', r[0]!.left === g && r[1]!.left + r[1]!.width === 1000 - g && r[1]!.left - (r[0]!.left + r[0]!.width) === g, r)
  t('pixel rects are positive', COLLAGE_TEMPLATES.every((x) => cellRects(x, 2400).every((c) => c.width > 0 && c.height > 0)))
}

// ---------- movie plan ----------
{
  const p = planMovie(5, 3)
  t('slides overlap by the crossfade', p.slides.every((s, i) => i === 0 || close(p.slides[i - 1]!.end - s.start, MOVIE.fade)))
  t('the last slide holds a little longer', close(p.duration, 5 * MOVIE.slide - 4 * MOVIE.fade + MOVIE.tail))
  t('zoom alternates in and out', p.slides[0]!.zoomTo > p.slides[0]!.zoomFrom && p.slides[1]!.zoomTo < p.slides[1]!.zoomFrom)
  t('same seed, same movie', JSON.stringify(planMovie(5, 3)) === JSON.stringify(p))
  t('empty plan', planMovie(0).duration === 0)
  t('landscape unless most are portrait', movieSize([1.5, 0.75, 1.33]).width === 1920 && movieSize([0.75, 0.66, 1.5]).width === 1080)
  const s = p.slides[0]!
  const v0 = slideView(s, s.start, 2400, 1350, 1920), v1 = slideView(s, s.end, 2400, 1350, 1920)
  const inside = (v: ReturnType<typeof slideView>) => v.sx >= -0.5 && v.sy >= -0.5 && v.sx + 1920 * v.scale <= 2400.5 && v.sy + 1080 * v.scale <= 1350.5
  t('the camera never leaves the picture', inside(v0) && inside(v1), [v0, v1])
}

// ---------- animation ----------
{
  const b = boomerang(5)
  t('boomerang goes forwards then back without repeating the ends', b.order.slice(0, 8).join() === '0,1,2,3,4,3,2,1')
  t('boomerang lasts at least 4 seconds', b.order.length / b.fps >= 4)
  t('few shots play slower', boomerang(3).fps < boomerang(12).fps)
  const w = 40, h = 30
  const a = new Uint8Array(w * h), c = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = ((x * 7) ^ (y * 13)) & 255
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) c[y * w + x] = a[Math.min(h - 1, Math.max(0, y - 2)) * w + Math.min(w - 1, Math.max(0, x + 3))]!
  const [dx, dy] = bestShift(a, c, w, h, 5)
  t('alignment finds a known shift', Math.abs(dx) === 3 && Math.abs(dy) === 2, [dx, dy])
}

// ---------- cinematic, depth, styles ----------
{
  t('cinematic size fits 1080p and keeps the shape', (() => { const s = cinematicSize(4000, 3000); return s.width <= CINEMATIC.long && s.height <= CINEMATIC.short && s.width % 2 === 0 && close(s.width / s.height, 4 / 3, 0.01) })(), cinematicSize(4000, 3000))
  t('portrait cinematic is portrait', (() => { const s = cinematicSize(3000, 4000); return s.height > s.width })())
  const d = depthInputSize(4032, 3024)
  t('depth input: multiples of 14, about 518 short side', d.width % 14 === 0 && d.height % 14 === 0 && Math.abs(Math.min(d.width, d.height) - 518) <= 7, d)
  t('test engine is on', usingTestCreateEngine())
  const img: Rgb = { width: 28, height: 14, data: new Uint8Array(28 * 14 * 3).fill(100) }
  const depth = await estimateDepth(img)
  t('depth is one value per pixel, 0..1', depth.length === 28 * 14 && depth.every((v) => v >= 0 && v <= 1))
  const st = await stylise('hayao', img)
  t('style output keeps the size', st.width === 28 && st.height === 14 && st.data.length === img.data.length)
  t('five styles, two without a model', STYLES.length === 5 && STYLES.filter((s) => !s.model).length === 2)
  t('unknown style is null', styleSpec('oil') === null)
  const ss = styleSize(4032, 3024, styleSpec('anime')!)
  t('model styles work in multiples of 32 within max side', ss.width % 32 === 0 && ss.height % 32 === 0 && Math.max(ss.width, ss.height) <= 1536 + 16, ss)
  const grad: Rgb = { width: 64, height: 48, data: new Uint8Array(64 * 48 * 3) }
  for (let i = 0; i < 64 * 48; i++) grad.data.fill((i % 64) * 4, i * 3, i * 3 + 3)
  for (const s of STYLES) {
    const out = await applyStyle(s, grad)
    t(`${s.label}: same size and the picture changed`, out.width === 64 && out.height === 48 && out.data.some((v, i) => v !== grad.data[i]))
  }
}

// ---------- suggestions ----------
{
  const at = (sec: number) => new Date(Date.UTC(2026, 5, 1, 10, 0, sec)).toISOString().slice(0, 19).replace('T', ' ')
  const h = (n: number) => n.toString(16).padStart(16, '0')
  t('phash distance', phashDistance(h(0), h(0b1011)) === 3 && phashDistance(null, h(1)) === 64)
  const items: ShotItem[] = [
    { id: 'a', takenAt: at(0), phash: h(0) }, { id: 'b', takenAt: at(1), phash: h(1) }, { id: 'c', takenAt: at(2), phash: h(3) },
    { id: 'd', takenAt: at(30), phash: h(0) }, { id: 'e', takenAt: at(31), phash: 'ffffffffffffffff' }, { id: 'f', takenAt: at(32), phash: h(0) },
  ]
  const bursts = findBursts(items)
  t('bursts: close in time and alike', bursts.length === 1 && bursts[0]!.map((x) => x.id).join() === 'a,b,c', bursts)
  t('long bursts are trimmed evenly', findBursts(Array.from({ length: 30 }, (_, i) => ({ id: String(i), takenAt: at(i), phash: h(0) })), { maxShots: 10 })[0]!.length === 10)
  t('evenly keeps the ends', evenly([1, 2, 3, 4, 5, 6, 7], 3).join() === '1,4,7')
  const dupes: ShotItem[] = [
    { id: 'x1', takenAt: at(0), phash: h(0), pixels: 10 }, { id: 'x2', takenAt: at(5), phash: h(1), pixels: 20 },
    { id: 'y', takenAt: at(4000), phash: 'ffff0000ffff0000' }, { id: 'z', takenAt: at(8000), phash: '0f0f0f0f0f0f0f0f', isFavorite: true },
  ]
  const best = pickBestShots(dupes, 10)
  t('best shots: one per near-duplicate group, the bigger one', best.map((x) => x.id).join() === 'x2,y,z', best.map((x) => x.id))
  const many = Array.from({ length: 100 }, (_, i) => ({ id: String(i), takenAt: at(i * 7200), phash: (BigInt(i) * 0x9e3779b97f4a7c15n % (1n << 64n)).toString(16).padStart(16, '0'), isFavorite: i % 10 === 0 }))
  const picked = pickBestShots(many, 20)
  t('best shots: capped, favourites kept, in time order', picked.length === 20 && many.filter((m) => m.isFavorite).every((f) => picked.includes(f)) && picked.every((p, i) => i === 0 || picked[i - 1]!.takenAt <= p.takenAt))
  t('date range: one day', dateRange(['2026-03-12 10:00:00']) === 'March 12, 2026')
  t('date range: a few days', dateRange(['2026-03-12 10:00:00', '2026-03-14 09:00:00']) === 'Mar 12 – 14, 2026')
  t('date range: months', dateRange(['2026-03-12 10:00:00', '2026-06-01 09:00:00']) === 'Mar – Jun 2026')
  t('date range: years', dateRange(['2019-03-12 10:00:00', '2026-06-01 09:00:00']) === '2019 – 2026')
  t('date range: nothing', dateRange([]) === null)
}

// ---------- encoding, music, names, models ----------
{
  const x = encodeArgs({ width: 1920, height: 1080, fps: 30, output: 'o.mp4', encoder: 'libx264' })
  t('x264: raw frames in, no audio, faststart', x.includes('pipe:0') && x.includes('-an') && x.includes('+faststart') && x.includes('libx264') && x[x.length - 1] === 'o.mp4')
  const n = encodeArgs({ width: 1920, height: 1080, fps: 30, output: 'o.mp4', encoder: 'h264_nvenc', audio: 'm.wav' })
  t('nvenc with music: aac, shortest', n.includes('h264_nvenc') && n.includes('aac') && n.includes('-shortest') && !n.includes('-an'))
  const m = synthMusic('calm', 3)
  t('music: right length, stereo', m.left.length === 3 * SAMPLE_RATE && m.right.length === m.left.length)
  let peak = 0
  for (const s of [...synthMusic('bright', 6).left, ...m.left]) peak = Math.max(peak, Math.abs(s))
  t('music: loud enough, never clips', peak > 0.2 && peak <= 1, peak)
  t('music: fades in from silence', Math.abs(m.left[0]!) < 1e-3)
  const wav = wavBytes(m.left, m.right)
  t('wav header', new TextDecoder().decode(wav.slice(0, 4)) === 'RIFF' && wav.length === 44 + m.left.length * 4)
  t('creation file name in local time', creationName('Collage', 'jpg', 60, new Date(Date.UTC(2027, 0, 1, 23, 30, 5))) === 'Collage_20270102_003005.jpg')
  t('four models, pinned by size and SHA-256, with licences', CREATE_MODELS.length === 4 && CREATE_MODELS.every((x) => /^[0-9a-f]{64}$/.test(x.sha256) && x.bytes > 0 && x.url.includes('/resolve/') && x.licence && x.source.startsWith('https://')))
}

// ---------- real renders ----------
const photo = (hue: number, w = 1600, h = 1200) => sharp({ create: { width: w, height: h, channels: 3, background: { r: hue, g: 255 - hue, b: 120 } } })
  .composite([{ input: Buffer.from(`<svg width="${w}" height="${h}"><circle cx="${w / 2}" cy="${h / 2}" r="${h / 4}" fill="#fff"/></svg>`) }]).png()
const fresh = async (p: ReturnType<typeof photo>) => sharp(await p.toBuffer())
{
  const jpg = await renderCollage(await Promise.all([10, 80, 160, 240].map((x) => fresh(photo(x)))), collageTemplate('4-1', 4)!, 'white', 800)
  const meta = await sharp(jpg).metadata()
  t('collage renders a square JPEG', meta.format === 'jpeg' && meta.width === 800 && meta.height === 800)
  const { data } = await sharp(jpg).raw().toBuffer({ resolveWithObject: true })
  t('collage gutter is the background colour', data[0]! > 240 && data[1]! > 240 && data[2]! > 240)
}

const ffmpeg = Bun.which('ffmpeg'), ffprobe = Bun.which('ffprobe')
if (!ffmpeg || !ffprobe) console.log('SKIP  video renders (no ffmpeg/ffprobe on PATH)')
else {
  const dir = join(process.env.PHOTOX_DATA_DIR!, 'create-unit')
  await mkdir(dir, { recursive: true })
  const probe = async (f: string) => {
    const p = Bun.spawn([ffprobe, '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', f], { stdout: 'pipe' })
    return JSON.parse(await new Response(p.stdout).text()) as { streams: { codec_type: string; codec_name: string; width?: number; height?: number }[]; format: { duration: string } }
  }
  try {
    const out = join(dir, 'movie.mp4')
    let reports = 0
    const r = await renderMovie({
      photos: [10, 120, 230].map((x, i) => () => fresh(photo(x, i === 1 ? 900 : 1600, i === 1 ? 1600 : 1200))), aspects: [4 / 3, 9 / 16, 4 / 3],
      title: 'Summer', subtitle: 'June 2026', mood: 'calm', output: out, audioTmp: join(dir, 'movie.wav'), onProgress: () => { reports++ },
    })
    const p = await probe(out)
    const v = p.streams.find((s) => s.codec_type === 'video')
    t('movie: H.264 1080p with AAC music', v?.codec_name === 'h264' && v.width === 1920 && v.height === 1080 && p.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'), p)
    t('movie: as long as planned', Math.abs(Number(p.format.duration) - r.duration) < 0.3, [p.format.duration, r.duration])
    t('movie: progress was reported and the wav removed', reports > 0 && !(await stat(join(dir, 'movie.wav')).catch(() => null)))

    const anim = join(dir, 'anim.mp4')
    await renderAnimation(await Promise.all([0, 1, 2, 3].map(async (i) => fresh(photo(100 + i * 5)))), anim)
    const pa = await probe(anim)
    t('animation: silent H.264 loop of about 4 s', pa.streams.length === 1 && pa.streams[0]!.codec_name === 'h264' && Number(pa.format.duration) >= 3.9, pa)

    const cine = join(dir, 'cine.mp4')
    const rc = await renderCinematic(await fresh(photo(60, 2000, 1500)), cine)
    const pc = await probe(cine)
    t('cinematic: 6 s H.264 at the planned size', pc.streams[0]?.width === rc.width && pc.streams[0]?.height === rc.height && Math.abs(Number(pc.format.duration) - CINEMATIC.seconds) < 0.2, [pc, rc])
  } catch (e) {
    t('video renders', false, String((e as Error)?.stack ?? e))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

console.log(`\n${pass} passed, ${failN} failed`)
process.exit(failN ? 1 : 0)
