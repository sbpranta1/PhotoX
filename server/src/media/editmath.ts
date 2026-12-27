/**
 * Pixel maths for non-destructive edits. Pure and dependency-free on purpose: the
 * server (sharp raw buffers), the web app (canvas) and the Flutter app (isolate)
 * all run these exact steps, so the live preview is the saved result.
 *
 * Everything works on 8-bit sRGB. Per edit we build one 256-entry tone LUT and one
 * 3x3 colour matrix, then do a single pass over the pixels (tone -> matrix ->
 * vibrance), then the spatial effects that need neighbours (sharpness, definition,
 * vignette). Tone is applied per channel: cheaper and identical in all three ports.
 */

export type Crop = { x: number; y: number; w: number; h: number }

/** Every slider, with its neutral value. Stored JSON may hold any subset (old rows). */
export type EditValues = {
  rotate: number
  straighten: number
  flipH: boolean
  flipV: boolean
  crop: Crop | null
  exposure: number
  brilliance: number
  highlights: number
  shadows: number
  contrast: number
  brightness: number
  blackPoint: number
  saturation: number
  vibrance: number
  warmth: number
  tint: number
  sharpness: number
  definition: number
  vignette: number
  filter: string
  filterStrength: number
}

export const NEUTRAL_EDITS: EditValues = {
  rotate: 0, straighten: 0, flipH: false, flipV: false, crop: null,
  exposure: 0, brilliance: 0, highlights: 0, shadows: 0, contrast: 0, brightness: 0, blackPoint: 0,
  saturation: 0, vibrance: 0, warmth: 0, tint: 0,
  sharpness: 0, definition: 0, vignette: 0,
  filter: 'none', filterStrength: 100,
}

/** Sliders the UI offers, in the order Adjust lists them. */
export const ADJUST_KEYS = [
  'exposure', 'brilliance', 'highlights', 'shadows', 'contrast', 'brightness', 'blackPoint',
  'saturation', 'vibrance', 'warmth', 'tint', 'sharpness', 'definition', 'vignette',
] as const
export type AdjustKey = (typeof ADJUST_KEYS)[number]

export const ADJUST_LABELS: Record<AdjustKey, string> = {
  exposure: 'Exposure', brilliance: 'Brilliance', highlights: 'Highlights', shadows: 'Shadows',
  contrast: 'Contrast', brightness: 'Brightness', blackPoint: 'Black point',
  saturation: 'Saturation', vibrance: 'Vibrance', warmth: 'Warmth', tint: 'Tint',
  sharpness: 'Sharpness', definition: 'Definition', vignette: 'Vignette',
}

export type Matrix3 = [number, number, number, number, number, number, number, number, number]

/**
 * A look. `values` are slider deltas added on top of the user's own sliders and
 * `matrix` is an optional channel mix; both are scaled by the strength slider.
 * Names are our own, so nothing here borrows another product's branding.
 */
export type FilterPreset = {
  id: string
  label: string
  group: 'basic' | 'vivid' | 'dramatic' | 'mono' | 'look'
  values?: Partial<Record<AdjustKey, number>>
  matrix?: Matrix3
}

const LUMA_R = 0.2126, LUMA_G = 0.7152, LUMA_B = 0.0722

/** Luma rows: the greyscale mix the old `mono` look used. */
const MONO: Matrix3 = [LUMA_R, LUMA_G, LUMA_B, LUMA_R, LUMA_G, LUMA_B, LUMA_R, LUMA_G, LUMA_B]
const SEPIA: Matrix3 = [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131]
const OLD_WARM: Matrix3 = [1.08, 0.02, 0, 0, 1.0, 0, 0, 0, 0.88]
const OLD_COOL: Matrix3 = [0.9, 0, 0, 0, 1.0, 0.02, 0, 0.02, 1.1]
/** Split tone used by the cooler monochromes: luma, then a slight blue cast. */
const SILVER: Matrix3 = [
  LUMA_R * 0.96, LUMA_G * 0.96, LUMA_B * 0.96,
  LUMA_R * 0.99, LUMA_G * 0.99, LUMA_B * 0.99,
  LUMA_R * 1.09, LUMA_G * 1.09, LUMA_B * 1.09,
]

export const FILTER_PRESETS: FilterPreset[] = [
  { id: 'none', label: 'Original', group: 'basic' },
  // Kept so edits saved by earlier versions keep their look.
  { id: 'vivid', label: 'Vivid', group: 'vivid', values: { saturation: 35, contrast: 12 } },
  { id: 'warm', label: 'Warm', group: 'basic', matrix: OLD_WARM },
  { id: 'cool', label: 'Cool', group: 'basic', matrix: OLD_COOL },
  { id: 'mono', label: 'Mono', group: 'mono', matrix: MONO },
  { id: 'sepia', label: 'Sepia', group: 'mono', matrix: SEPIA },
  { id: 'fade', label: 'Fade', group: 'basic', values: { saturation: -20, contrast: -19, brightness: 10, blackPoint: 14 } },
  // Vivid family.
  { id: 'vivid-warm', label: 'Vivid warm', group: 'vivid', values: { saturation: 35, contrast: 12, warmth: 26 } },
  { id: 'vivid-cool', label: 'Vivid cool', group: 'vivid', values: { saturation: 35, contrast: 12, warmth: -26 } },
  // Dramatic family: deeper blacks, flatter highlights.
  { id: 'dramatic', label: 'Dramatic', group: 'dramatic', values: { contrast: 30, blackPoint: 18, highlights: -14, saturation: -8 } },
  { id: 'dramatic-warm', label: 'Dramatic warm', group: 'dramatic', values: { contrast: 30, blackPoint: 18, highlights: -14, saturation: -8, warmth: 24 } },
  { id: 'dramatic-cool', label: 'Dramatic cool', group: 'dramatic', values: { contrast: 30, blackPoint: 18, highlights: -14, saturation: -8, warmth: -24 } },
  // Monochrome family.
  { id: 'silvertone', label: 'Silvertone', group: 'mono', values: { contrast: 14, shadows: 10 }, matrix: SILVER },
  { id: 'noir', label: 'Noir', group: 'mono', values: { contrast: 42, blackPoint: 26, highlights: 8 }, matrix: MONO },
  // Looks. Our own names and numbers.
  { id: 'driftwood', label: 'Driftwood', group: 'look', values: { saturation: -14, warmth: 16, shadows: 14, blackPoint: 10, contrast: 6 } },
  { id: 'harbor', label: 'Harbor', group: 'look', values: { warmth: -20, tint: -8, contrast: 16, shadows: 8 } },
  { id: 'marigold', label: 'Marigold', group: 'look', values: { warmth: 30, saturation: 16, brilliance: 14, highlights: 6 } },
  { id: 'rosewater', label: 'Rosewater', group: 'look', values: { tint: 18, warmth: 10, saturation: -8, shadows: 16, contrast: -6 } },
  { id: 'cinder', label: 'Cinder', group: 'look', values: { saturation: -34, contrast: 22, blackPoint: 14, warmth: -8 } },
  { id: 'juniper', label: 'Juniper', group: 'look', values: { tint: -18, saturation: 10, contrast: 10, shadows: 6 } },
  { id: 'tide', label: 'Tide', group: 'look', values: { warmth: -14, brilliance: 18, saturation: 8, blackPoint: -8 } },
  { id: 'copper', label: 'Copper', group: 'look', values: { warmth: 22, tint: 8, saturation: -18, contrast: 18, blackPoint: 12 } },
]

export const FILTER_IDS = FILTER_PRESETS.map((f) => f.id)

const PRESET_BY_ID: Record<string, FilterPreset> = (() => {
  const m: Record<string, FilterPreset> = {}
  for (const p of FILTER_PRESETS) m[p.id] = p
  return m
})()

export const presetFor = (id: string): FilterPreset => PRESET_BY_ID[id] ?? PRESET_BY_ID.none!

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
/** Clamp first, then round, so JS and Dart agree on negatives and .5 cases. */
const byte = (v: number) => Math.round(clamp(v, 0, 255))

/** Fill a partial (old stored JSON, or a UI draft) with neutral defaults. */
export function fillEdits(e: Partial<EditValues> | null | undefined): EditValues {
  const out: EditValues = { ...NEUTRAL_EDITS }
  if (!e) return out
  for (const k of Object.keys(NEUTRAL_EDITS) as (keyof EditValues)[]) {
    const v = (e as Record<string, unknown>)[k]
    if (v !== undefined && v !== null) (out as Record<string, unknown>)[k] = v
    else if (k === 'crop' && v === null) out.crop = null
  }
  return out
}

/** The user's sliders plus the chosen look, scaled by its strength. */
export function effectiveValues(e: EditValues): EditValues {
  const p = presetFor(e.filter)
  const k = clamp(e.filterStrength, 0, 100) / 100
  const out: EditValues = { ...e }
  if (p.values && k > 0) {
    for (const key of Object.keys(p.values) as AdjustKey[]) out[key] = e[key] + p.values[key]! * k
  }
  return out
}

const srgbToLinear = (x: number) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4))
const linearToSrgb = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)

/** Mid grey, the pivot the contrast slider turns around (128/255, as the old code used). */
const PIVOT = 128 / 255

/**
 * 256-entry tone curve. Exposure works in linear light (a stop per 100), the rest
 * are sRGB-domain curves; every step is monotonic so the curve never folds back.
 */
export function buildToneLut(v: EditValues): Uint8Array {
  const stops = v.exposure / 100
  const bright = 1 + v.brightness / 250
  const k = 1 + v.contrast / 125
  const bp = (v.blackPoint / 100) * 0.25
  const sh = v.shadows / 100
  const hi = v.highlights / 100
  const bl = v.brilliance / 100
  const expGain = stops === 0 ? 1 : Math.pow(2, stops)
  const lut = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    let x = i / 255
    if (expGain !== 1) x = linearToSrgb(clamp01(srgbToLinear(x) * expGain))
    if (bright !== 1) x = x * bright
    x = clamp01(x)
    // Brilliance: open the shadows and ease the highlights back, the "flatter but
    // punchier" move; shadows/highlights then do the same thing under user control.
    if (bl !== 0) { const d = 1 - x; x = clamp01(x + bl * (0.35 * d * d - 0.25 * x * x)) }
    if (sh !== 0) { const d = 1 - x; x = clamp01(x + sh * 0.35 * d * d) }
    if (hi !== 0) x = clamp01(x + hi * 0.35 * x * x)
    if (bp !== 0) x = clamp01(bp >= 1 ? 0 : (x - bp) / (1 - bp))
    if (k !== 1) x = clamp01(k * (x - PIVOT) + PIVOT)
    lut[i] = byte(x * 255)
  }
  return lut
}

export const IDENTITY_MATRIX: Matrix3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

export function multiplyMatrix(a: Matrix3, b: Matrix3): Matrix3 {
  const o = [0, 0, 0, 0, 0, 0, 0, 0, 0] as unknown as Matrix3
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!
  }
  return o
}

const mixMatrix = (m: Matrix3, k: number): Matrix3 =>
  m.map((v, i) => IDENTITY_MATRIX[i]! * (1 - k) + v * k) as Matrix3

/** Luma-preserving saturation. */
export function saturationMatrix(s: number): Matrix3 {
  const r = LUMA_R * (1 - s), g = LUMA_G * (1 - s), b = LUMA_B * (1 - s)
  return [r + s, g, b, r, g + s, b, r, g, b + s]
}

/** Temperature: red up / blue down for positive, with a touch of green to hold luma. */
export function warmthMatrix(w: number): Matrix3 {
  return [1 + 0.18 * w, 0, 0, 0, 1 + 0.02 * w, 0, 0, 0, 1 - 0.18 * w]
}

/** Green (negative) to magenta (positive). */
export function tintMatrix(t: number): Matrix3 {
  return [1 + 0.06 * t, 0, 0, 0, 1 - 0.12 * t, 0, 0, 0, 1 + 0.06 * t]
}

/** Look first, then temperature and tint, then saturation. */
export function buildColorMatrix(v: EditValues, filter: string, filterStrength: number): Matrix3 {
  const p = presetFor(filter)
  const k = clamp(filterStrength, 0, 100) / 100
  let m: Matrix3 = p.matrix && k > 0 ? mixMatrix(p.matrix, k) : IDENTITY_MATRIX
  const w = v.warmth / 100, t = v.tint / 100, s = 1 + v.saturation / 100
  if (w !== 0) m = multiplyMatrix(warmthMatrix(w), m)
  if (t !== 0) m = multiplyMatrix(tintMatrix(t), m)
  if (s !== 1) m = multiplyMatrix(saturationMatrix(s), m)
  return m
}

const isIdentityMatrix = (m: Matrix3) => m.every((v, i) => v === IDENTITY_MATRIX[i])
const isIdentityLut = (l: Uint8Array) => { for (let i = 0; i < 256; i++) if (l[i] !== i) return false; return true }

/** Everything precomputed once per edit. */
export type Pipeline = {
  lut: Uint8Array
  matrix: Matrix3
  vibrance: number
  sharpness: number
  definition: number
  vignette: number
  perPixel: boolean
}

export function buildPipeline(edits: Partial<EditValues>): Pipeline {
  const filled = fillEdits(edits)
  const v = effectiveValues(filled)
  const lut = buildToneLut(v)
  const matrix = buildColorMatrix(v, filled.filter, filled.filterStrength)
  const vibrance = v.vibrance / 100
  return {
    lut, matrix, vibrance,
    sharpness: v.sharpness / 100,
    definition: v.definition / 100,
    vignette: v.vignette / 100,
    perPixel: !isIdentityLut(lut) || !isIdentityMatrix(matrix) || vibrance !== 0,
  }
}

/** True when the colour maths would not change a single pixel. */
export const isNeutralColor = (edits: Partial<EditValues>): boolean => {
  const p = buildPipeline(edits)
  return !p.perPixel && p.sharpness === 0 && p.definition === 0 && p.vignette === 0
}

/**
 * Skin protection for vibrance: warm colours where red > green > blue in roughly
 * skin proportions only get part of the boost, so faces do not go orange.
 */
function skinGuard(r: number, g: number, b: number): number {
  if (!(r > g && g > b)) return 1
  const span = r - b
  if (span < 8) return 1
  const h = (g - b) / span
  return h > 0.2 && h < 0.8 ? 0.45 : 1
}

/** Tone LUT, colour matrix and vibrance, in place. One pass, no allocation. */
export function applyColorPass(data: Uint8Array | Uint8ClampedArray, channels: number, p: Pipeline): void {
  if (!p.perPixel) return
  const { lut, matrix: m, vibrance: vib } = p
  const flat = !isIdentityMatrix(m)
  for (let i = 0; i < data.length; i += channels) {
    let r = lut[data[i]!]!, g = lut[data[i + 1]!]!, b = lut[data[i + 2]!]!
    if (flat) {
      const nr = m[0]! * r + m[1]! * g + m[2]! * b
      const ng = m[3]! * r + m[4]! * g + m[5]! * b
      const nb = m[6]! * r + m[7]! * g + m[8]! * b
      r = clamp(nr, 0, 255); g = clamp(ng, 0, 255); b = clamp(nb, 0, 255)
    }
    if (vib !== 0) {
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b
      const sat = mx <= 0 ? 0 : (mx - mn) / mx
      const d = 1 - sat
      const gain = vib * d * d * skinGuard(r, g, b)
      if (gain !== 0) {
        const l = LUMA_R * r + LUMA_G * g + LUMA_B * b
        r = l + (r - l) * (1 + gain)
        g = l + (g - l) * (1 + gain)
        b = l + (b - l) * (1 + gain)
      }
    }
    data[i] = byte(r); data[i + 1] = byte(g); data[i + 2] = byte(b)
  }
}

/** Rec.709 luma plane, the input to the sharpness and definition masks. */
function lumaPlane(data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: number): Uint8Array {
  const out = new Uint8Array(width * height)
  for (let i = 0, j = 0; j < out.length; i += channels, j++) {
    out[j] = byte(LUMA_R * data[i]! + LUMA_G * data[i + 1]! + LUMA_B * data[i + 2]!)
  }
  return out
}

/** Separable box blur of a single plane; `radius` in pixels, edges clamped. */
function boxBlur(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius < 1) return src.slice()
  const tmp = new Uint8Array(width * height), out = new Uint8Array(width * height)
  const n = radius * 2 + 1
  for (let y = 0; y < height; y++) {
    const row = y * width
    let sum = 0
    for (let k = -radius; k <= radius; k++) sum += src[row + clamp(k, 0, width - 1)]!
    for (let x = 0; x < width; x++) {
      tmp[row + x] = byte(sum / n)
      sum += src[row + clamp(x + radius + 1, 0, width - 1)]! - src[row + clamp(x - radius, 0, width - 1)]!
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0
    for (let k = -radius; k <= radius; k++) sum += tmp[clamp(k, 0, height - 1) * width + x]!
    for (let y = 0; y < height; y++) {
      out[y * width + x] = byte(sum / n)
      sum += tmp[clamp(y + radius + 1, 0, height - 1) * width + x]! - tmp[clamp(y - radius, 0, height - 1) * width + x]!
    }
  }
  return out
}

/**
 * Unsharp mask on luma: add the high-frequency part back to every channel, so
 * sharpening never shifts hue. Radius 1 (fine detail), amount up to 1.5x.
 */
export function applySharpness(data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: number, amount: number): void {
  if (amount === 0 || width < 3 || height < 3) return
  const luma = lumaPlane(data, width, height, channels)
  const blur = boxBlur(luma, width, height, 1)
  const a = amount * 1.5
  for (let j = 0, i = 0; j < luma.length; j++, i += channels) {
    const edge = (luma[j]! - blur[j]!) * a
    if (edge === 0) continue
    data[i] = byte(data[i]! + edge); data[i + 1] = byte(data[i + 1]! + edge); data[i + 2] = byte(data[i + 2]! + edge)
  }
}

/**
 * Definition (clarity): the same idea at a coarse radius, weighted towards the
 * midtones so skies and blacks stay clean.
 */
export function applyDefinition(data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: number, amount: number, frame?: Frame): void {
  if (amount === 0 || width < 3 || height < 3) return
  const f = frame ?? { x: 0, y: 0, w: width, h: height }
  // The radius follows the picture the viewer ends up with, so a preview of a cropped
  // photo gets the same clarity as the saved render rather than a coarser one.
  const radius = Math.max(2, Math.round(Math.min(f.w, f.h) / 150))
  const luma = lumaPlane(data, width, height, channels)
  const blur = boxBlur(luma, width, height, radius)
  const a = amount * 0.6
  for (let j = 0, i = 0; j < luma.length; j++, i += channels) {
    const t = luma[j]! / 255
    const mask = 4 * t * (1 - t) // 1 at mid grey, 0 at both ends
    const edge = (luma[j]! - blur[j]!) * a * mask
    if (edge === 0) continue
    data[i] = byte(data[i]! + edge); data[i + 1] = byte(data[i + 1]! + edge); data[i + 2] = byte(data[i + 2]! + edge)
  }
}

/**
 * Radial darkening (positive) or lightening (negative) from 55% of the way out, centred
 * on `frame` (the part of the buffer that will actually be seen) rather than on the
 * buffer, so a preview that crops with a transform still puts the vignette where the
 * saved render will put it.
 */
export function applyVignette(data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: number, amount: number, frame?: Frame): void {
  if (amount === 0 || width < 2 || height < 2) return
  const f = frame ?? { x: 0, y: 0, w: width, h: height }
  const cx = f.x + (f.w - 1) / 2, cy = f.y + (f.h - 1) / 2
  const hx = Math.max(1, (f.w - 1) / 2), hy = Math.max(1, (f.h - 1) / 2)
  const norm = 1 / (hx * hx + hy * hy)
  const start = 0.55
  for (let y = 0; y < height; y++) {
    const dy = y - cy
    for (let x = 0; x < width; x++) {
      const dx = x - cx
      const r = Math.sqrt((dx * dx + dy * dy) * norm)
      if (r <= start) continue
      const t = (r - start) / (1 - start)
      const f = t * t * (3 - 2 * t) // smoothstep
      const gain = 1 - amount * 0.9 * f
      const i = (y * width + x) * channels
      data[i] = byte(data[i]! * gain); data[i + 1] = byte(data[i + 1]! * gain); data[i + 2] = byte(data[i + 2]! * gain)
    }
  }
}

/** The whole colour pipeline over an interleaved 8-bit buffer, in place. */
export function processPixels(
  data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: number, edits: Partial<EditValues>, frame?: Frame,
): void {
  const p = buildPipeline(edits)
  applyColorPass(data, channels, p)
  // Sharpness works at a one-pixel radius, so it does not care where the crop is.
  applySharpness(data, width, height, channels, p.sharpness)
  applyDefinition(data, width, height, channels, p.definition, frame)
  applyVignette(data, width, height, channels, p.vignette, frame)
}

// ---------- Enhance (a pure function of the histogram, not AI) ----------

export type ImageStats = {
  /** Luma histogram, 256 buckets. */
  histogram: number[]
  count: number
  /** 0.5th and 99.5th percentile luma. */
  black: number
  white: number
  mean: number
  /** Mean luma of the darkest and brightest fifths. */
  shadowMean: number
  highlightMean: number
  /** Share of pixels below 52 and above 235: how much of the picture is actually dark or clipped. */
  shadowWeight: number
  highlightWeight: number
  /** Mean HSV saturation, 0..1. */
  saturation: number
}

export function imageStats(data: Uint8Array | Uint8ClampedArray, channels: number): ImageStats {
  const histogram = new Array<number>(256).fill(0)
  let satSum = 0, count = 0
  for (let i = 0; i + channels - 1 < data.length; i += channels) {
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!
    histogram[byte(LUMA_R * r + LUMA_G * g + LUMA_B * b)]! += 1
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
    satSum += mx <= 0 ? 0 : (mx - mn) / mx
    count++
  }
  return statsFromHistogram(histogram, count, count === 0 ? 0 : satSum / count)
}

/** Split out so tests can feed synthetic histograms. */
export function statsFromHistogram(histogram: number[], count: number, saturation: number): ImageStats {
  const empty = { histogram, count, black: 0, white: 255, mean: 0, shadowMean: 0, highlightMean: 255, shadowWeight: 0, highlightWeight: 0, saturation }
  if (count <= 0) return empty
  const pct = (p: number) => {
    const target = count * p
    let seen = 0
    for (let i = 0; i < 256; i++) { seen += histogram[i]!; if (seen >= target) return i }
    return 255
  }
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * histogram[i]!
  const black = pct(0.005), white = pct(0.995)
  const bandMean = (lo: number, hi: number) => {
    let n = 0, s = 0
    for (let i = lo; i <= hi; i++) { n += histogram[i]!; s += i * histogram[i]! }
    return n === 0 ? (lo + hi) / 2 : s / n
  }
  const bandShare = (lo: number, hi: number) => {
    let n = 0
    for (let i = lo; i <= hi; i++) n += histogram[i]!
    return n / count
  }
  return {
    histogram, count, black, white,
    mean: sum / count,
    shadowMean: bandMean(0, 51),
    highlightMean: bandMean(204, 255),
    shadowWeight: bandShare(0, 51),
    highlightWeight: bandShare(236, 255),
    saturation,
  }
}

/** Share of pixels a tone curve maps to pure black and to pure white. */
export function clippedShare(histogram: number[], count: number, edits: Partial<EditValues>): { black: number; white: number } {
  if (count <= 0) return { black: 0, white: 0 }
  const lut = buildToneLut(fillEdits(edits))
  let black = 0, white = 0
  for (let i = 0; i < 256; i++) {
    const n = histogram[i]!
    if (lut[i] === 0) black += n
    else if (lut[i] === 255) white += n
  }
  return { black: black / count, white: white / count }
}

/** How much of the picture auto may newly crush or blow out, on top of what already was. */
const MAX_NEW_CLIP = 0.01

/**
 * Suggested slider values from the histogram: a gentle levels stretch, a shadow lift and
 * a little vibrance. The result is ordinary slider values the user can tweak or undo.
 *
 * Deliberately timid: a picture that is already reasonable is left alone, the picture is
 * never darkened unless its highlights really are blown, and the levels moves are walked
 * back until they clip no more than MAX_NEW_CLIP of the pixels (measured on the tone
 * curve itself, so the guarantee holds whatever the formulas below do).
 */
export function autoEnhance(s: ImageStats): Partial<Record<AdjustKey, number>> {
  if (s.count <= 0) return {}
  const out: Partial<Record<AdjustKey, number>> = {}

  // Exposure, in stops (100 = one stop), towards a 46% mean but only part of the way.
  // Brightening a dark picture is safe; darkening is not (a landscape is mostly sky, and
  // pulling the sky down takes the foreground with it), so only do it when the
  // highlights are actually blown.
  if (s.mean > 1) {
    const stops = Math.log2(117 / s.mean)
    const up = Math.round(clamp(stops * 0.5, 0, 0.35) * 100)
    // "Blown" means pixels sitting at the very top of the scale, not merely a bright
    // picture: a high-key photo with a clean white point is left where the author put it.
    let blown = 0
    for (let i = 248; i < 256; i++) blown += s.histogram[i]!
    const down = blown / s.count > 0.01 ? Math.round(clamp(stops * 0.4, -0.25, 0) * 100) : 0
    const exposure = stops > 0 ? up : down
    if (Math.abs(exposure) > 10) out.exposure = exposure
  }
  // Shadows and highlights follow how much of the picture is actually down there or
  // clipped, not the mean of the band (which is low in any normal histogram).
  const shadows = clamp(Math.round((s.shadowWeight - 0.25) * 120), 0, 30)
  if (shadows > 3) out.shadows = shadows
  const highlights = clamp(-Math.round((s.highlightWeight - 0.08) * 120), -22, 0)
  if (highlights < -3) out.highlights = highlights
  const vibrance = clamp(Math.round(((0.35 - s.saturation) / 0.35) * 20), 0, 18)
  if (vibrance > 3) out.vibrance = vibrance

  // Levels: lift a washed-out black point and open a flat range, then back both off until
  // they clip little enough. One slider step is worth ~0.64 luma levels of black point.
  let blackPoint = clamp(Math.round((s.black - 10) * 0.9), 0, 25)
  const range = s.white - s.black
  let contrast = range < 170 ? clamp(Math.round(((170 - range) / 170) * 40), 0, 18) : 0
  const before = clippedShare(s.histogram, s.count, out)
  for (let guard = 0; guard < 64 && (blackPoint > 0 || contrast > 0); guard++) {
    const after = clippedShare(s.histogram, s.count, { ...out, blackPoint, contrast })
    if (after.black - before.black <= MAX_NEW_CLIP && after.white - before.white <= MAX_NEW_CLIP) break
    if (blackPoint > 0) blackPoint -= 1
    else contrast -= 1
  }
  if (blackPoint > 2) out.blackPoint = blackPoint
  if (contrast > 2) out.contrast = contrast
  return out
}

// ---------- Geometry ----------

/**
 * How much a WxH picture must shrink so that, rotated by `deg`, the largest
 * centred rectangle of the same shape has no empty corners.
 */
export function straightenScale(width: number, height: number, deg: number): number {
  const a = Math.abs(deg) * Math.PI / 180
  if (a === 0) return 1
  const cos = Math.cos(a), sin = Math.sin(a)
  return Math.min(width / (width * cos + height * sin), height / (width * sin + height * cos))
}

/** The part of a buffer that will actually be seen, in buffer pixels. */
export type Frame = { x: number; y: number; w: number; h: number }

/** A crop moved with the picture through one clockwise quarter turn. */
const turnCrop = (c: Crop): Crop => ({ x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w })

/**
 * Where the finished picture sits inside the untouched source bitmap.
 *
 * The server crops before it runs the pixel maths, so the vignette is centred on the crop.
 * A preview that renders the colour maths over the whole bitmap and crops with a transform
 * has to say so: this maps the crop back through straighten, the mirrors and the quarter
 * turn into source pixels, and the result goes to processPixels as its `frame`.
 *
 * The straighten angle itself is not applied (the rect stays axis-aligned to the source),
 * which leaves the vignette ellipse very slightly rotated against the saved render.
 */
export function sourceFrame(edits: Partial<EditValues>, width: number, height: number): Frame {
  const e = fillEdits(edits)
  const turned = e.rotate === 90 || e.rotate === 270
  const zoom = straightenScale(turned ? height : width, turned ? width : height, e.straighten)
  const c = e.crop ? clampCrop(e.crop) : { x: 0, y: 0, w: 1, h: 1 }
  // Fractions of the straightened picture, then of the rotated and mirrored one.
  let r: Crop = { x: (1 - zoom) / 2 + c.x * zoom, y: (1 - zoom) / 2 + c.y * zoom, w: c.w * zoom, h: c.h * zoom }
  if (e.flipH) r = { ...r, x: 1 - r.x - r.w }
  if (e.flipV) r = { ...r, y: 1 - r.y - r.h }
  // Undo the quarter turn: three more turns put a clockwise one back where it started.
  for (let n = (4 - e.rotate / 90) % 4; n > 0; n--) r = turnCrop(r)
  return { x: r.x * width, y: r.y * height, w: r.w * width, h: r.h * height }
}

export const clampCrop = (c: Crop): Crop => {
  const x = clamp(c.x, 0, 0.99), y = clamp(c.y, 0, 0.99)
  return { x, y, w: clamp(c.w, 0.01, 1 - x), h: clamp(c.h, 0.01, 1 - y) }
}

/** True when nothing at all would change, so the server can drop the edits row. */
export function isIdentityEdits(edits: Partial<EditValues>): boolean {
  const e = fillEdits(edits)
  return e.rotate === 0 && e.straighten === 0 && !e.flipH && !e.flipV && !e.crop && isNeutralColor(e)
}
