// Unit tests for the edit pipeline (media/editmath.ts + media/edits.ts). Run: bun scripts/unit-editor.ts
process.env.PHOTOX_DATA_DIR ??= `${process.env.TEMP ?? '/tmp'}/photox-unit-editor`
import sharp from 'sharp'
import {
  ADJUST_KEYS, FILTER_PRESETS, IDENTITY_MATRIX, autoEnhance, buildColorMatrix, buildPipeline, buildToneLut, clippedShare,
  clampCrop, fillEdits, imageStats, isIdentityEdits, isNeutralColor, multiplyMatrix, processPixels,
  saturationMatrix, sourceFrame, statsFromHistogram, straightenScale, type EditValues, type ImageStats,
} from '../src/media/editmath'
import { EditsSchema, applyEdits, editedSize, isIdentity } from '../src/media/edits'
import { vectors } from './edit-vectors'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}
const E = (o: Partial<EditValues> = {}) => EditsSchema.parse(o)

// --- schema is backwards compatible
const legacy = { rotate: 90, flipH: true, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, brightness: 10, contrast: -5, saturation: 20, filter: 'vivid' }
const parsedLegacy = EditsSchema.safeParse(legacy)
t('an edits row written by v0.6 still parses', parsedLegacy.success, parsedLegacy.success ? '' : parsedLegacy.error.message)
t('new fields default to neutral', parsedLegacy.success
  && parsedLegacy.data.straighten === 0 && parsedLegacy.data.flipV === false && parsedLegacy.data.exposure === 0
  && parsedLegacy.data.vibrance === 0 && parsedLegacy.data.filterStrength === 100, parsedLegacy.success ? parsedLegacy.data : '')
t('every old filter id is still accepted', ['none', 'vivid', 'warm', 'cool', 'mono', 'sepia', 'fade'].every((f) => EditsSchema.safeParse({ filter: f }).success))
t('an unknown filter id is rejected', !EditsSchema.safeParse({ filter: 'not-a-look' }).success)
t('an empty object is a complete neutral edit', EditsSchema.safeParse({}).success && isIdentity(E()))
t('straighten is bounded to +/-45', !EditsSchema.safeParse({ straighten: 46 }).success && EditsSchema.safeParse({ straighten: -45 }).success)
t('sliders are bounded to +/-100', !EditsSchema.safeParse({ exposure: 101 }).success && !EditsSchema.safeParse({ vibrance: -101 }).success)
t('fillEdits keeps a partial row and fills the rest', (() => {
  const f = fillEdits({ contrast: 20 } as Partial<EditValues>)
  return f.contrast === 20 && f.exposure === 0 && f.filter === 'none' && f.crop === null
})())

// --- identity is a no-op
const probe = new Uint8Array([0, 0, 0, 17, 99, 240, 128, 128, 128, 255, 255, 255, 224, 172, 140])
{
  const copy = probe.slice()
  processPixels(copy, 5, 1, 3, {})
  t('identity changes no pixel', copy.every((v, i) => v === probe[i]))
  t('identity tone LUT is 1:1', buildToneLut(fillEdits({})).every((v, i) => v === i))
  t('identity colour matrix is the identity', buildColorMatrix(fillEdits({}), 'none', 100).every((v, i) => v === IDENTITY_MATRIX[i]))
  t('isNeutralColor on a neutral edit', isNeutralColor({}))
  t('isIdentityEdits on a neutral edit', isIdentityEdits({}))
  t('a geometry-only edit is not identity', !isIdentityEdits({ straighten: 2 }) && !isIdentityEdits({ flipV: true }) && !isIdentityEdits({ rotate: 90 }))
  t('filter none at any strength is neutral', isNeutralColor({ filter: 'none', filterStrength: 30 }))
  t('a look at strength 0 is neutral', isNeutralColor({ filter: 'noir', filterStrength: 0 }))
  t('a look at strength 100 is not', !isNeutralColor({ filter: 'noir', filterStrength: 100 }))
}

// --- tone curve
{
  // The brightness and contrast sliders keep exactly the maths v0.6 used, so photos
  // edited before this release render the same.
  const br = 1 + 10 / 250, k = 1 - 5 / 125, pivot = 128 / 255
  const lut = buildToneLut(fillEdits({ brightness: 10, contrast: -5 }))
  const want = (i: number) => Math.round(Math.min(255, Math.max(0, (Math.min(1, (i / 255) * br) - pivot) * k * 255 + pivot * 255)))
  let worst = 0
  for (let i = 0; i < 256; i++) worst = Math.max(worst, Math.abs(lut[i]! - want(i)))
  t('brightness+contrast match the v0.6 formula', worst <= 1, worst)

  for (const key of ADJUST_KEYS) {
    if (key === 'sharpness' || key === 'definition' || key === 'vignette') continue
    for (const v of [-100, -40, 40, 100]) {
      const l = buildToneLut(fillEdits({ [key]: v } as Partial<EditValues>))
      let mono = true
      for (let i = 1; i < 256; i++) if (l[i]! < l[i - 1]!) mono = false
      const changes = key === 'saturation' || key === 'vibrance' || key === 'warmth' || key === 'tint' ? true : l.some((x, i) => x !== i)
      t(`tone curve for ${key}=${v} is monotonic and does something`, mono && changes)
    }
  }
  // Exposure doubles the light, not the 8-bit code value, so check it through the sRGB curve.
  const toLinear = (x: number) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4))
  const fromLinear = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)
  const stop = (i: number, f: number) => Math.round(Math.min(1, fromLinear(Math.min(1, toLinear(i / 255) * f))) * 255)
  t('exposure +100 doubles the light', buildToneLut(fillEdits({ exposure: 100 }))[64] === stop(64, 2), buildToneLut(fillEdits({ exposure: 100 }))[64])
  t('exposure -100 halves it', buildToneLut(fillEdits({ exposure: -100 }))[128] === stop(128, 0.5), buildToneLut(fillEdits({ exposure: -100 }))[128])
  t('black and white stay put with contrast only', (() => { const l = buildToneLut(fillEdits({ contrast: 100 })); return l[0] === 0 && l[255] === 255 })())
  t('blackPoint+100 crushes the bottom quarter', buildToneLut(fillEdits({ blackPoint: 100 }))[60] === 0)
}

// --- colour matrices
{
  t('saturation 1 is the identity', saturationMatrix(1).every((v, i) => Math.abs(v - IDENTITY_MATRIX[i]!) < 1e-12))
  t('saturation 0 is a luma mix', (() => { const m = saturationMatrix(0); return Math.abs(m[0]! - 0.2126) < 1e-12 && Math.abs(m[4]! - 0.7152) < 1e-12 && m[0] === m[3] && m[3] === m[6] })())
  t('matrix multiply is the identity on the right', multiplyMatrix(saturationMatrix(1.4), IDENTITY_MATRIX).every((v, i) => Math.abs(v - saturationMatrix(1.4)[i]!) < 1e-12))
  const grey = new Uint8Array([128, 128, 128])
  const sat = grey.slice()
  processPixels(sat, 1, 1, 3, { saturation: 100 })
  t('saturation leaves grey alone', sat[0] === 128 && sat[1] === 128 && sat[2] === 128, Array.from(sat))
  const warm = new Uint8Array([128, 128, 128])
  processPixels(warm, 1, 1, 3, { warmth: 50 })
  t('warmth pushes red up and blue down', warm[0]! > 128 && warm[2]! < 128, Array.from(warm))
  const tint = new Uint8Array([128, 128, 128])
  processPixels(tint, 1, 1, 3, { tint: 50 })
  t('positive tint goes magenta', tint[1]! < 128 && tint[0]! > 128, Array.from(tint))
  const mono = new Uint8Array([200, 40, 60])
  processPixels(mono, 1, 1, 3, { filter: 'mono' })
  t('mono gives one grey value', mono[0] === mono[1] && mono[1] === mono[2], Array.from(mono))
  const half = new Uint8Array([200, 40, 60])
  processPixels(half, 1, 1, 3, { filter: 'mono', filterStrength: 50 })
  t('a look at half strength lands between', half[0]! > mono[0]! && half[0]! < 200, Array.from(half))
}

// --- vibrance protects what is already saturated
{
  const dull = new Uint8Array([120, 130, 140]), loud = new Uint8Array([255, 0, 0])
  const dullBefore = dull[2]! - dull[0]!, loudBefore = loud[0]! - loud[1]!
  processPixels(dull, 1, 1, 3, { vibrance: 100 })
  processPixels(loud, 1, 1, 3, { vibrance: 100 })
  t('vibrance opens up a muted colour', dull[2]! - dull[0]! > dullBefore, Array.from(dull))
  t('vibrance barely touches a saturated one', loud[0]! - loud[1]! <= loudBefore + 1, Array.from(loud))
  const skin = new Uint8Array([224, 172, 140]), nonSkin = new Uint8Array([140, 172, 224])
  const skinSpread = skin[0]! - skin[2]!, otherSpread = nonSkin[2]! - nonSkin[0]!
  processPixels(skin, 1, 1, 3, { vibrance: 100 })
  processPixels(nonSkin, 1, 1, 3, { vibrance: 100 })
  t('skin tones get less vibrance than other hues', (skin[0]! - skin[2]!) - skinSpread < (nonSkin[2]! - nonSkin[0]!) - otherSpread,
    [Array.from(skin), Array.from(nonSkin)])
}

// --- spatial effects
{
  const edge = () => { const d = new Uint8Array(9 * 9 * 3); for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) { const v = x < 4 ? 60 : 190; const i = (y * 9 + x) * 3; d[i] = v; d[i + 1] = v; d[i + 2] = v } return d }
  const sharp9 = edge()
  processPixels(sharp9, 9, 9, 3, { sharpness: 100 })
  const at = (d: Uint8Array, x: number, y: number) => d[(y * 9 + x) * 3]!
  t('sharpness overshoots both sides of an edge', at(sharp9, 3, 4) < 60 && at(sharp9, 4, 4) > 190, [at(sharp9, 3, 4), at(sharp9, 4, 4)])
  const flat = new Uint8Array(9 * 9 * 3).fill(128)
  processPixels(flat, 9, 9, 3, { sharpness: 100, definition: 100 })
  t('sharpness and definition leave a flat field alone', flat.every((v) => v === 128))
  const vig = new Uint8Array(9 * 9 * 3).fill(200)
  processPixels(vig, 9, 9, 3, { vignette: 100 })
  t('vignette darkens the corners only', at(vig, 0, 0) < 200 && at(vig, 4, 4) === 200, [at(vig, 0, 0), at(vig, 4, 4)])
  const vig2 = new Uint8Array(9 * 9 * 3).fill(100)
  processPixels(vig2, 9, 9, 3, { vignette: -100 })
  t('negative vignette lightens them', at(vig2, 0, 0) > 100)
  const rgba = new Uint8Array([10, 20, 30, 77])
  processPixels(rgba, 1, 1, 4, { contrast: 50 })
  t('alpha is left untouched', rgba[3] === 77)
}

// --- enhance
{
  const flat = statsFromHistogram(new Array(256).fill(100), 25600, 0.35)
  t('a well-exposed flat histogram needs almost nothing', Object.keys(autoEnhance(flat)).length === 0, autoEnhance(flat))
  const dark = statsFromHistogram(new Array(256).fill(0).map((_, i) => (i < 40 ? 500 : 1)), 500 * 40 + 216, 0.1)
  const d = autoEnhance(dark)
  t('a dark photo gets exposure and shadows', (d.exposure ?? 0) > 0 && (d.shadows ?? 0) > 0, d)
  const washed = statsFromHistogram(new Array(256).fill(0).map((_, i) => (i > 60 && i < 230 ? 200 : 0)), 200 * 169, 0.3)
  const w = autoEnhance(washed)
  t('washed-out blacks get a black point', (w.blackPoint ?? 0) > 0, w)
  const clipped = statsFromHistogram(new Array(256).fill(0).map((_, i) => (i > 250 ? 800 : 2)), 800 * 5 + 2 * 251, 0.5)
  t('a clipped photo pulls the highlights back', (autoEnhance(clipped).highlights ?? 0) < 0, autoEnhance(clipped))
  const grey = statsFromHistogram(new Array(256).fill(100), 25600, 0.02)
  t('a flat, colourless photo gets vibrance', (autoEnhance(grey).vibrance ?? 0) > 0, autoEnhance(grey))
  t('an empty histogram suggests nothing', Object.keys(autoEnhance(statsFromHistogram(new Array(256).fill(0), 0, 0))).length === 0)
  const stats = imageStats(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 0, 0]), 3)
  t('imageStats counts every pixel', stats.count === 4, stats.count)
  t('imageStats measures saturation', stats.saturation > 0.2 && stats.saturation < 0.3, stats.saturation)
  t('every enhance suggestion is an integer slider value',
    vectors.enhance.every((c) => Object.values(c.result).every((v) => Number.isInteger(v) && Math.abs(v as number) <= 100)))
}

// --- enhance stays conservative on realistic histograms
{
  /** A lobe of `n` pixels around `mu` with spread `sigma`, as a 256-bucket histogram. */
  const lobe = (h: number[], mu: number, sigma: number, n: number) => {
    for (let i = 0; i < 256; i++) h[i]! += n * Math.exp(-((i - mu) ** 2) / (2 * sigma * sigma))
    return h
  }
  const hist = (...lobes: [number, number, number][]) => {
    const h = new Array<number>(256).fill(0)
    for (const [mu, sigma, n] of lobes) lobe(h, mu, sigma, n)
    return h.map((v) => Math.round(v))
  }
  const statsOf = (h: number[], sat = 0.3) => statsFromHistogram(h, h.reduce((a, b) => a + b, 0), sat)
  const scenes: { name: string; stats: ImageStats }[] = [
    { name: 'balanced', stats: statsOf(hist([118, 55, 4000])) },
    { name: 'low-key', stats: statsOf(hist([45, 28, 6000], [150, 20, 300])) },
    { name: 'high-key', stats: statsOf(hist([195, 20, 5000])) },
    { name: 'backlit landscape (dark foreground, bright sky)', stats: statsOf(hist([38, 22, 4000], [214, 18, 5000])) },
    { name: 'washed-out scan', stats: statsOf(hist([150, 30, 5000])) },
    { name: 'blown highlights', stats: statsOf(hist([120, 40, 300], [254, 2, 8000])) },
  ]
  for (const sc of scenes) {
    const sug = autoEnhance(sc.stats)
    const before = clippedShare(sc.stats.histogram, sc.stats.count, {})
    const after = clippedShare(sc.stats.histogram, sc.stats.count, sug)
    t(`${sc.name}: auto clips no more than 1% extra`,
      after.black - before.black <= 0.0101 && after.white - before.white <= 0.0101,
      { sug, before, after })
    t(`${sc.name}: auto stays in gentle territory`,
      Object.entries(sug).every(([, v]) => Math.abs(v) <= 35), sug)
  }
  const balanced = autoEnhance(scenes[0]!.stats)
  t('a balanced photo is barely touched', Object.values(balanced).every((v) => Math.abs(v) <= 10), balanced)
  const backlit = autoEnhance(scenes[3]!.stats)
  t('a backlit landscape is not darkened', (backlit.exposure ?? 0) >= 0, backlit)
  t('a backlit landscape lifts its shadows instead', (backlit.shadows ?? 0) > 0, backlit)
  t('a backlit landscape does not crush the black point', (backlit.blackPoint ?? 0) === 0, backlit)
  const highKey = autoEnhance(scenes[2]!.stats)
  t('a clean high-key photo is not pulled down', (highKey.exposure ?? 0) === 0, highKey)
  const blown = autoEnhance(scenes[5]!.stats)
  t('really blown highlights do get pulled back', (blown.highlights ?? 0) < 0 && (blown.exposure ?? 0) <= 0, blown)
  const lowKey = autoEnhance(scenes[1]!.stats)
  t('a low-key photo is brightened', (lowKey.exposure ?? 0) > 0, lowKey)
  t('a 100-blackPoint curve is reported as clipping a lot',
    clippedShare(scenes[3]!.stats.histogram, scenes[3]!.stats.count, { blackPoint: 100 }).black > 0.3)
  t('clippedShare on an empty histogram is zero', clippedShare(new Array(256).fill(0), 0, { blackPoint: 100 }).black === 0)
}

// --- the crop-relative frame (what keeps a transform-cropped preview honest)
{
  const whole = sourceFrame({}, 1600, 1200)
  t('no geometry: the frame is the whole buffer', whole.x === 0 && whole.y === 0 && whole.w === 1600 && whole.h === 1200, whole)
  const mid = sourceFrame({ crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }, 1600, 1200)
  t('a centre crop maps to the middle of the source', mid.x === 400 && mid.y === 300 && mid.w === 800 && mid.h === 600, mid)
  // The crop is stored against what the user sees, so under a clockwise quarter turn the
  // top-left of the display is the bottom-left of the source.
  const turn = sourceFrame({ rotate: 90, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } }, 1600, 1200)
  t('a crop under a quarter turn lands in the right corner', turn.x === 0 && turn.y === 600 && turn.w === 800 && turn.h === 600, turn)
  const mirror = sourceFrame({ flipH: true, crop: { x: 0, y: 0, w: 0.25, h: 1 } }, 1600, 1200)
  t('a crop under a mirror lands on the other side', mirror.x === 1200 && mirror.w === 400, mirror)
  const spun = sourceFrame({ straighten: 20 }, 1600, 1200)
  t('a straighten shrinks the frame and keeps it centred',
    spun.w < 1600 && Math.abs(spun.x - (1600 - spun.w) / 2) < 0.01 && Math.abs(spun.y - (1200 - spun.h) / 2) < 0.01, spun)
  const off = sourceFrame({ crop: { x: 0.9, y: 0, w: 1, h: 1 } }, 1600, 1200)
  t('a crop that runs off the edge is clamped like the render', Math.round(off.x + off.w) === 1600, off)

  // A cropped vignette must darken the corners of the crop, not of the whole bitmap.
  const W = 64, H = 64
  const flat = () => new Uint8Array(W * H * 3).fill(200)
  const at = (d: Uint8Array, x: number, y: number) => d[(y * W + x) * 3]!
  const crop = { x: 0, y: 0, w: 0.5, h: 0.5 }
  const framed = flat()
  processPixels(framed, W, H, 3, { vignette: 100, crop }, sourceFrame({ crop }, W, H))
  t('the vignette darkens the corner of the crop', at(framed, 0, 0) < 200)
  t('and leaves the middle of the crop alone', at(framed, 8, 8) === 200, at(framed, 8, 8))
  const unframed = flat()
  processPixels(unframed, W, H, 3, { vignette: 100, crop })
  // Same edit, no frame: the far corner of the crop sits near the middle of the whole
  // bitmap, so it would have been left bright and the crop would look evenly lit.
  t('without a frame the crop corner is missed', at(framed, 31, 31) < 200 && at(unframed, 31, 31) === 200, [at(framed, 31, 31), at(unframed, 31, 31)])

  // The cropped preview and the cropped render must agree pixel for pixel.
  const src = new Uint8Array(W * H * 3)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3
    src[i] = (x * 4) % 256; src[i + 1] = (y * 4) % 256; src[i + 2] = ((x + y) * 2) % 256
  }
  const edits = { vignette: 70, definition: 50, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }
  const preview = Uint8Array.from(src)
  processPixels(preview, W, H, 3, edits, sourceFrame(edits, W, H))
  const cw = W / 2, ch = H / 2
  const cut = new Uint8Array(cw * ch * 3)
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const from = ((y + H / 4) * W + x + W / 4) * 3, to = (y * cw + x) * 3
    cut[to] = src[from]!; cut[to + 1] = src[from + 1]!; cut[to + 2] = src[from + 2]!
  }
  processPixels(cut, cw, ch, 3, edits)
  let worst = 0
  for (let y = 2; y < ch - 2; y++) for (let x = 2; x < cw - 2; x++) {
    const a = ((y + H / 4) * W + x + W / 4) * 3, b = (y * cw + x) * 3
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(preview[a + k]! - cut[b + k]!))
  }
  // Only the blur at the crop edge differs: the preview still has neighbours there.
  t('a transform-cropped preview matches the cropped render', worst <= 2, worst)
}

// --- frame vectors: the Dart port checks itself against the same cases
{
  let bad = ''
  for (const c of vectors.frames) {
    const data = new Uint8Array(16 * 16 * 3)
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const i = (y * 16 + x) * 3, edge = x >= 8 ? 70 : 0
        data[i] = Math.min(255, 16 * x + edge); data[i + 1] = Math.min(255, 16 * y + edge); data[i + 2] = Math.min(255, 8 * (x + y) + edge)
      }
    }
    processPixels(data, 16, 16, 3, c.edits, c.frame)
    if (!c.output.every((v, i) => v === data[i])) { bad = c.name; break }
  }
  t(`${vectors.frames.length} frame vectors match`, bad === '', bad)
  const named = vectors.frames.find((c) => c.name === 'frame: centre crop')!
  t('the stored frame is the one sourceFrame computes',
    JSON.stringify(sourceFrame(named.edits, 16, 16)) === JSON.stringify(named.frame), named.frame)
}

// --- test vectors: the same file the Flutter port checks itself against
{
  let bad = ''
  for (const c of vectors.pixels) {
    const data = new Uint8Array(vectors.probes.length * 3)
    vectors.probes.forEach((p, i) => { data[i * 3] = p[0]!; data[i * 3 + 1] = p[1]!; data[i * 3 + 2] = p[2]! })
    processPixels(data, vectors.probes.length, 1, 3, c.edits)
    if (!c.output.every((v, i) => v === data[i])) { bad = c.name; break }
  }
  t(`${vectors.pixels.length} pixel vectors (every slider and every look) match`, bad === '', bad)
  t('there is a vector for every filter preset', FILTER_PRESETS.every((f) => vectors.pixels.some((c) => c.name === `filter:${f.id}`)))
  t('there is a vector for every adjust slider',
    ADJUST_KEYS.every((k) => vectors.pixels.some((c) => c.name === `${k}+40`) || vectors.images.some((c) => c.name.startsWith(k))))
  let badImage = ''
  for (const c of vectors.images) {
    const w = 16, h = 16
    const data = new Uint8Array(w * h * 3)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3, edge = x >= 8 ? 70 : 0
        data[i] = Math.min(255, 16 * x + edge); data[i + 1] = Math.min(255, 16 * y + edge); data[i + 2] = Math.min(255, 8 * (x + y) + edge)
      }
    }
    processPixels(data, w, h, 3, c.edits)
    if (!c.output.every((v, i) => v === data[i])) { badImage = c.name; break }
  }
  t(`${vectors.images.length} spatial-effect image vectors match`, badImage === '', badImage)
}

// --- geometry
{
  t('straighten 0 does not zoom', straightenScale(100, 100, 0) === 1)
  t('straightening always zooms in', straightenScale(1600, 1200, 5) < 1 && straightenScale(1600, 1200, -5) === straightenScale(1600, 1200, 5))
  t('a 45 degree square loses about 30%', Math.abs(straightenScale(100, 100, 45) - 0.70710678) < 1e-6, straightenScale(100, 100, 45))
  t('clampCrop keeps the rect inside', (() => { const c = clampCrop({ x: 0.8, y: 0.8, w: 1, h: 1 }); return c.x + c.w <= 1.0001 && c.y + c.h <= 1.0001 })())
  t('editedSize swaps on a quarter turn', JSON.stringify(editedSize(1600, 1200, { rotate: 90 })) === '{"width":1200,"height":1600}')
  t('editedSize applies the crop', JSON.stringify(editedSize(1600, 1200, { crop: { x: 0, y: 0, w: 0.5, h: 0.5 } })) === '{"width":800,"height":600}')
  t('editedSize clamps an off-edge crop the way the render does', JSON.stringify(editedSize(1600, 1200, { crop: { x: 0.9, y: 0.9, w: 1, h: 1 } })) === JSON.stringify({ width: 160, height: 120 }), editedSize(1600, 1200, { crop: { x: 0.9, y: 0.9, w: 1, h: 1 } }))
  t('editedSize shrinks when straightened', (editedSize(1600, 1200, { straighten: 10 }).width ?? 0) < 1600)
  t('editedSize passes null dimensions through', editedSize(null, null, { rotate: 90 }).width === null)
}

// --- the whole pipeline through sharp
{
  const src = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 40, g: 110, b: 190 } } })
    .composite([{ input: Buffer.from('<svg width="400" height="300"><rect x="0" y="0" width="200" height="300" fill="#eeddaa"/><rect x="0" y="0" width="400" height="80" fill="#223344"/></svg>') }])
    .png().toBuffer()
  const open = () => sharp(src)
  const sizeOf = async (e: Partial<EditValues>) => { const m = await (await applyEdits(open(), E(e))).png().metadata(); return { width: m.width, height: m.height } }

  const plain = await sizeOf({})
  t('an identity edit keeps the size', plain.width === 400 && plain.height === 300, plain)
  const turned = await sizeOf({ rotate: 90 })
  t('rotate 90 swaps the size', turned.width === 300 && turned.height === 400, turned)
  const cropped = await sizeOf({ crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } })
  t('crop takes the asked-for fraction', cropped.width === 200 && cropped.height === 150, cropped)
  const straightened = await sizeOf({ straighten: 8 })
  t('straighten zooms instead of showing empty corners', (straightened.width ?? 0) < 400 && (straightened.height ?? 0) < 300, straightened)
  t('straighten matches editedSize', Math.abs((straightened.width ?? 0) - (editedSize(400, 300, { straighten: 8 }).width ?? 0)) <= 1,
    [straightened.width, editedSize(400, 300, { straighten: 8 }).width])

  const pixelsOf = async (e: Partial<EditValues>) => (await (await applyEdits(open(), E(e))).raw().toBuffer())
  const before = await pixelsOf({})
  const after = await pixelsOf({ exposure: 40, filter: 'marigold' })
  t('a colour edit actually changes the pixels', before.length === after.length && !before.equals(after))
  const identityPixels = await pixelsOf({})
  t('an identity edit round-trips the pixels unchanged', before.equals(identityPixels))
  const flipped = await pixelsOf({ flipV: true })
  t('flipV mirrors top to bottom', flipped.length === before.length && !flipped.equals(before))

  // Preview and full-size must agree on the look, not just the geometry.
  const look: Partial<EditValues> = { exposure: 20, contrast: 25, vibrance: 50, filter: 'harbor', filterStrength: 80 }
  const full = await (await applyEdits(open(), E(look))).resize(40, 30, { fit: 'fill' }).raw().toBuffer()
  const prev = await (await applyEdits(open(), E(look), 120)).resize(40, 30, { fit: 'fill' }).raw().toBuffer()
  let worst = 0
  for (let i = 0; i < full.length; i++) worst = Math.max(worst, Math.abs(full[i]! - prev[i]!))
  t('a preview-size render matches the full-size one', worst <= 12, worst)

  // A v0.6 row must still render, and its look must be close to what v0.6 produced.
  const legacyRender = await (await applyEdits(open(), EditsSchema.parse(legacy))).png().metadata()
  t('a v0.6 edits row still renders', (legacyRender.width ?? 0) > 0 && (legacyRender.height ?? 0) > 0, legacyRender.width)
  const vividNow = await (await applyEdits(open(), E({ filter: 'vivid' }))).stats()
  const vividThen = await open().modulate({ saturation: 1.35 }).linear(1.1, 128 * (1 - 1.1)).stats()
  const drift = Math.max(...vividNow.channels.map((ch, i) => Math.abs(ch.mean - vividThen.channels[i]!.mean)))
  t('the vivid look still looks like v0.6 vivid', drift <= 14, drift)
}

// --- pipeline reuse
{
  const p = buildPipeline({ contrast: 30, filter: 'noir' })
  t('buildPipeline precomputes one LUT and one matrix', p.lut.length === 256 && p.matrix.length === 9 && p.perPixel)
  t('buildPipeline flags a colour-free edit', !buildPipeline({ rotate: 90 }).perPixel)
}

console.log(`\n${pass} passed, ${failN} failed`)
if (failN > 0) process.exit(1)
