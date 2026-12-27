// Generates shared/edit-vectors.json: fixed input pixels -> expected output pixels for every
// slider, every filter and the enhance calculation. The server unit tests and the Flutter app's
// test/editor_test.dart both check themselves against this file, which is what keeps the three
// ports of media/editmath.ts pixel-identical.
//   bun scripts/edit-vectors.ts            (re)write the file
//   bun scripts/edit-vectors.ts --check    fail when it is out of date
import { ADJUST_KEYS, FILTER_PRESETS, autoEnhance, processPixels, sourceFrame, statsFromHistogram, type EditValues } from '../src/media/editmath'

/** Probe colours: primaries, greys, a skin-ish tone and a couple of near-clipping values. */
const PROBES: [number, number, number][] = [
  [0, 0, 0], [8, 8, 8], [64, 64, 64], [128, 128, 128], [192, 192, 192], [247, 247, 247], [255, 255, 255],
  [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255],
  [224, 172, 140], [176, 120, 96], [32, 80, 160], [200, 40, 60], [96, 160, 72],
]

/** A deterministic 16x16 test picture: a diagonal gradient with a hard edge down the middle. */
function testImage(): Uint8Array {
  const w = 16, h = 16
  const data = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3
      const edge = x >= 8 ? 70 : 0
      data[i] = Math.min(255, 16 * x + edge)
      data[i + 1] = Math.min(255, 16 * y + edge)
      data[i + 2] = Math.min(255, 8 * (x + y) + edge)
    }
  }
  return data
}

const pixelCase = (name: string, edits: Partial<EditValues>) => {
  const data = new Uint8Array(PROBES.length * 3)
  PROBES.forEach((p, i) => { data[i * 3] = p[0]; data[i * 3 + 1] = p[1]; data[i * 3 + 2] = p[2] })
  processPixels(data, PROBES.length, 1, 3, edits)
  return { name, edits, output: Array.from(data) }
}

const imageCase = (name: string, edits: Partial<EditValues>) => {
  const data = testImage()
  processPixels(data, 16, 16, 3, edits)
  return { name, edits, output: Array.from(data) }
}

/**
 * A crop-aware case: `frame` is where the finished picture sits in the 16x16 source, and the
 * output is the pixel maths run over the whole source with that frame, which is what a
 * preview that crops with a transform has to do.
 */
const frameCase = (name: string, edits: Partial<EditValues>) => {
  const frame = sourceFrame(edits, 16, 16)
  const data = testImage()
  processPixels(data, 16, 16, 3, edits, frame)
  return { name, edits, frame, output: Array.from(data) }
}

const pixels = [
  pixelCase('identity', {}),
  ...ADJUST_KEYS.flatMap((k) => [
    pixelCase(`${k}+100`, { [k]: 100 } as Partial<EditValues>),
    pixelCase(`${k}-100`, { [k]: -100 } as Partial<EditValues>),
    pixelCase(`${k}+40`, { [k]: 40 } as Partial<EditValues>),
  ]).filter((c) => !/^(sharpness|definition|vignette)/.test(c.name)),
  ...FILTER_PRESETS.map((f) => pixelCase(`filter:${f.id}`, { filter: f.id })),
  ...FILTER_PRESETS.filter((f) => f.id !== 'none').map((f) => pixelCase(`filter:${f.id}@45`, { filter: f.id, filterStrength: 45 })),
  pixelCase('legacy edits row', { rotate: 90, flipH: true, brightness: 10, contrast: -5, saturation: 20, filter: 'vivid' }),
  pixelCase('stacked', { exposure: 25, shadows: 30, highlights: -20, blackPoint: 12, contrast: 15, vibrance: 40, warmth: 20, tint: -10, filter: 'driftwood', filterStrength: 70 }),
]

const images = [
  imageCase('sharpness+100', { sharpness: 100 }),
  imageCase('sharpness-60', { sharpness: -60 }),
  imageCase('definition+100', { definition: 100 }),
  imageCase('vignette+80', { vignette: 80 }),
  imageCase('vignette-80', { vignette: -80 }),
  imageCase('spatial stack', { sharpness: 50, definition: 40, vignette: 30, contrast: 10 }),
]

const frames = [
  frameCase('frame: no geometry', { vignette: 80, definition: 60 }),
  frameCase('frame: centre crop', { crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, vignette: 80, definition: 60 }),
  frameCase('frame: corner crop', { crop: { x: 0, y: 0, w: 0.4, h: 0.6 }, vignette: 80 }),
  frameCase('frame: crop under a quarter turn', { rotate: 90, crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, vignette: 70 }),
  frameCase('frame: crop under both mirrors', { flipH: true, flipV: true, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, vignette: 70 }),
  frameCase('frame: crop under a straighten', { straighten: 12, crop: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 }, vignette: 70 }),
  frameCase('frame: rotate 270 mirrored and cropped', { rotate: 270, flipH: true, crop: { x: 0.3, y: 0.05, w: 0.6, h: 0.5 }, vignette: 60, definition: 40 }),
  frameCase('frame: a crop that runs off the edge is clamped', { crop: { x: 0.9, y: 0.9, w: 1, h: 1 }, vignette: 60 }),
]

/** Synthetic histograms: flat, dark, bright, low-contrast and clipped. */
function histogram(fill: (i: number) => number) {
  const h = new Array<number>(256).fill(0)
  for (let i = 0; i < 256; i++) h[i] = fill(i)
  return h
}
const HISTS: { name: string; histogram: number[]; saturation: number }[] = [
  { name: 'flat', histogram: histogram(() => 100), saturation: 0.35 },
  { name: 'dark', histogram: histogram((i) => (i < 40 ? 500 : i < 90 ? 40 : 1)), saturation: 0.12 },
  { name: 'bright clipped', histogram: histogram((i) => (i > 250 ? 800 : i > 180 ? 60 : 2)), saturation: 0.5 },
  { name: 'low contrast', histogram: histogram((i) => (i > 100 && i < 150 ? 400 : 0)), saturation: 0.2 },
  { name: 'washed out blacks', histogram: histogram((i) => (i > 60 && i < 230 ? 200 : 0)), saturation: 0.3 },
  { name: 'empty', histogram: histogram(() => 0), saturation: 0 },
]
const enhance = HISTS.map((h) => {
  const count = h.histogram.reduce((a, b) => a + b, 0)
  const stats = statsFromHistogram(h.histogram, count, h.saturation)
  return { name: h.name, histogram: h.histogram, saturation: h.saturation, stats: { ...stats, histogram: undefined }, result: autoEnhance(stats) }
})

export const vectors = {
  version: 1,
  note: 'Generated by server/scripts/edit-vectors.ts. Do not edit by hand.',
  probes: PROBES,
  pixels,
  images,
  frames,
  enhance,
}

if (import.meta.main) {
  const path = new URL('../../shared/edit-vectors.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
  const json = JSON.stringify(vectors) + '\n' // compact: it is machine-written and machine-read
  if (process.argv.includes('--check')) {
    const have = await Bun.file(path).text().catch(() => '')
    if (have !== json) { console.error('shared/edit-vectors.json is out of date: run bun scripts/edit-vectors.ts'); process.exit(1) }
    console.log('edit vectors up to date')
  } else {
    await Bun.write(path, json)
    console.log(`Wrote ${pixels.length} pixel, ${images.length} image, ${frames.length} frame and ${enhance.length} enhance cases to shared/edit-vectors.json`)
  }
}
