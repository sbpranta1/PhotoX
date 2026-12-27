import { writeStored } from '../lib/stored'
import sharp, { type Channels, type Sharp } from 'sharp'
import { z } from '@hono/zod-openapi'
import {
  FILTER_IDS, clampCrop, fillEdits, isIdentityEdits, processPixels, straightenScale, type EditValues,
} from './editmath'

const slider = (description: string) => z.number().int().min(-100).max(100).default(0).openapi({ description })

/**
 * Non-destructive edits. Stored as JSON on the asset row; the original file is never
 * touched. Every field has a neutral default, so rows written by older versions
 * (rotate/flipH/crop/brightness/contrast/saturation/filter only) still parse.
 */
export const EditsSchema = z.object({
  rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0).openapi({ description: 'Clockwise quarter turns, applied first' }),
  straighten: z.number().min(-45).max(45).default(0).openapi({ description: 'Fine rotation in degrees, clockwise; the picture is zoomed so no empty corners show' }),
  flipH: z.boolean().default(false).openapi({ description: 'Mirror left-right, after rotating' }),
  flipV: z.boolean().default(false).openapi({ description: 'Mirror top-bottom, after rotating' }),
  crop: z.object({
    x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.01).max(1), h: z.number().min(0.01).max(1),
  }).nullable().default(null).openapi({ description: 'Fractions (0-1) of the rotated and straightened picture' }),

  exposure: slider('Stops of exposure, 100 = one stop'),
  brilliance: slider('Opens the shadows and eases the highlights back'),
  highlights: slider('Brightens (positive) or recovers (negative) the bright end'),
  shadows: slider('Lifts (positive) or deepens (negative) the dark end'),
  contrast: slider('Contrast around mid grey'),
  brightness: slider('Overall brightness'),
  blackPoint: slider('Where black starts'),

  saturation: slider('Colour intensity'),
  vibrance: slider('Boosts muted colours, protects already-saturated and skin tones'),
  warmth: slider('Temperature, warm (positive) to cool (negative)'),
  tint: slider('Green (negative) to magenta (positive)'),

  sharpness: slider('Unsharp mask on fine detail'),
  definition: slider('Local contrast in the midtones'),
  vignette: slider('Darkens (positive) or lightens (negative) the corners'),

  filter: z.enum(FILTER_IDS as [string, ...string[]]).default('none').openapi({ description: 'Preset look' }),
  filterStrength: z.number().int().min(0).max(100).default(100).openapi({ description: 'How much of the look to apply' }),
}).openapi('Edits')
export type Edits = z.infer<typeof EditsSchema>

export const isIdentity = (e: Edits) => isIdentityEdits(e as Partial<EditValues>)

/** Materialize a pipeline as a raw buffer so the next step starts from fixed pixels. */
async function raw(img: Sharp) {
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height, channels: info.channels }
}

const fromRaw = (r: { data: Buffer; width: number; height: number; channels: number }) =>
  sharp(r.data, { raw: { width: r.width, height: r.height, channels: r.channels as Channels } })

/**
 * Apply edits to an already auto-oriented image. Returns a new pipeline (input is
 * materialized so geometry happens in a fixed order). `maxSide` shrinks the working
 * copy first (previews). Colour runs in one pass over the raw buffer, so a 48 MP
 * original costs one decode, one pass and one encode.
 */
export async function applyEdits(img: Sharp, e: Edits, maxSide?: number): Promise<Sharp> {
  let base = img.clone()
  if (maxSide) {
    // Keep enough pixels that a tight crop still fills the target size.
    const zoom = e.crop ? 1 / Math.max(0.05, Math.min(e.crop.w, e.crop.h)) : 1
    const side = Math.min(8192, Math.round(maxSide * zoom))
    base = base.resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
  }

  let step = fromRaw(await raw(base))
  if (e.rotate) step = step.rotate(e.rotate)
  if (e.flipH) step = step.flop()
  if (e.flipV) step = step.flip()
  let turned = await raw(step)

  if (e.straighten) {
    // Rotate onto a larger canvas, then take the biggest centred rectangle of the
    // same shape so the corners the rotation exposed are never shown.
    const keepW = Math.max(1, Math.round(turned.width * straightenScale(turned.width, turned.height, e.straighten)))
    const keepH = Math.max(1, Math.round(turned.height * straightenScale(turned.width, turned.height, e.straighten)))
    const spun = await raw(fromRaw(turned).rotate(e.straighten, { background: { r: 0, g: 0, b: 0, alpha: 0 } }))
    const width = Math.min(keepW, spun.width), height = Math.min(keepH, spun.height)
    turned = await raw(fromRaw(spun).extract({
      left: Math.floor((spun.width - width) / 2), top: Math.floor((spun.height - height) / 2), width, height,
    }))
  }

  let out = fromRaw(turned)
  if (e.crop) {
    const c = clampCrop(e.crop)
    const { width: W, height: H } = turned
    const left = Math.round(c.x * W), top = Math.round(c.y * H)
    const width = Math.max(1, Math.min(W - left, Math.round(c.w * W))), height = Math.max(1, Math.min(H - top, Math.round(c.h * H)))
    out = out.extract({ left, top, width, height })
  }
  if (turned.channels === 4) out = out.flatten({ background: '#ffffff' })

  const done = await raw(out.toColourspace('srgb'))
  processPixels(done.data, done.width, done.height, done.channels, e as Partial<EditValues>)
  return fromRaw(done)
}

/** Render to WebP and store it encrypted. Returns the rendered size. */
export async function writeWebp(img: Sharp, path: string, box: { width: number; height: number }, quality: number) {
  const { data, info } = await img.clone().resize({ ...box, fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer({ resolveWithObject: true })
  await writeStored(path, data)
  return info
}

/** Size of the picture after rotating, straightening and cropping (what the grid and viewer show). */
export function editedSize(width: number | null, height: number | null, rawEdits: unknown): { width: number | null; height: number | null } {
  if (!rawEdits || !width || !height) return { width, height }
  const e = fillEdits(rawEdits as Partial<EditValues>)
  let w = width, h = height
  if (e.rotate === 90 || e.rotate === 270) [w, h] = [h, w]
  if (e.straighten) {
    const s = straightenScale(w, h, e.straighten)
    w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s))
  }
  // The same clamp the render uses, so a crop that runs off the edge is reported at the
  // size it will actually come out at.
  if (e.crop) {
    const c = clampCrop(e.crop)
    w = Math.max(1, Math.round(w * c.w)); h = Math.max(1, Math.round(h * c.h))
  }
  return { width: w, height: h }
}
