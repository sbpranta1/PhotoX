/**
 * The Create tab's jobs: each creation renders in the one-worker `create` lane and is saved as a new item in
 * the owner's library through the normal ingest path (dedupe, scan, quota, thumbnails, faces, Smart search),
 * so it shows up, syncs and backs up like any photo or video. The source photos are never changed.
 *
 * The job row is the creation's record: `payload` says what to make (and whose it is), `progress` carries
 * the fraction done and, once saved, `resultAssetId`. GET /create/jobs/{id} reads it back.
 */
import { mkdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../../db'
import type { Asset, User } from '../../db/schema'
import { EncryptWriter } from '../../lib/cryptfile'
import { fail } from '../../lib/errors'
import { ingestStaged, newStagingPath } from '../../lib/ingest'
import { getSettings } from '../../lib/settings'
import { absPath, getDefaultLocation, getLocation } from '../../lib/storage'
import { readStored } from '../../lib/stored'
import { EditsSchema, applyEdits, isIdentity } from '../edits'
import { PREVIEW, derivativeFor, loadImage, openImage } from '../process'
import { SNIFF_BYTES } from '../sniff'
import { renderAnimation } from './animation'
import { renderCinematic } from './cinematic'
import { collageTemplate, renderCollage } from './collage'
import { usingTestCreateEngine } from './engine'
import { createModelReady, createModelsReady, type CreateModelKey } from './models'
import { renderMovie } from './movie'
import type { Mood } from './music'
import { fromRgb, toRgb } from './raster'
import { applyStyle, styleSize, styleSpec, type StyleKey } from './styles'
import { dateRange, forgetTopics, pickBestShots, topicShots, type TopicKind } from './suggest'
import type { Sharp } from 'sharp'

export const CREATE_LIMITS = { collage: [2, 9], movie: [3, 50], animation: [3, 20] } as const

export type CreateKind = 'collage' | 'movie' | 'animation' | 'cinematic' | 'remix'
export type CreatePayload =
  | { kind: 'collage'; ownerId: string; tzOffset: number; assetIds: string[]; templateId: string; background: 'white' | 'black' }
  | { kind: 'movie'; ownerId: string; tzOffset: number; assetIds: string[]; title: string; subtitle: string | null; mood: Mood }
  | { kind: 'animation'; ownerId: string; tzOffset: number; assetIds: string[] }
  | { kind: 'cinematic'; ownerId: string; tzOffset: number; assetIds: string[] }
  | { kind: 'remix'; ownerId: string; tzOffset: number; assetIds: string[]; style: StyleKey }

/** Creations (and their AI half) can be switched off by an admin. */
export async function createSettings() { return (await getSettings()).create }
/** True when the depth and style models are usable (or the test stand-ins are on). */
export async function createAiReady(key?: CreateModelKey): Promise<boolean> {
  if (!(await createSettings()).ai) return false
  if (usingTestCreateEngine()) return true
  return key ? createModelReady(key) : createModelsReady()
}

const A = schema.assets
/** The owner's own, ready, visible photos, in the order asked for. Anything else is a 404 for the whole request. */
export async function ownPhotos(uid: string, ids: string[]): Promise<Asset[]> {
  const unique = [...new Set(ids)]
  if (!unique.length) return []
  const list = await db.select().from(A).where(and(inArray(A.id, unique), eq(A.ownerId, uid), isNull(A.deletedAt), eq(A.isLocked, false)))
  const byId = new Map(list.map((a) => [a.id, a]))
  const out: Asset[] = []
  for (const id of unique) {
    const a = byId.get(id)
    if (!a) fail(404, 'NOT_FOUND', 'One of the photos was not found')
    if (a.type !== 'image') fail(400, 'NOT_A_PHOTO', `${a.originalFilename} is a video; creations use photos`)
    if (a.status !== 'ready') fail(409, 'NOT_READY', `${a.originalFilename} is still being processed`)
    out.push(a)
  }
  return out
}

/** The photos behind a movie topic, best shots first pick. */
export async function movieShots(uid: string, kind: TopicKind, key: string, max = 30) {
  const shots = pickBestShots(await topicShots(uid, kind, key), max)
  return { ids: shots.map((s) => s.id), subtitle: dateRange(shots.map((s) => s.takenAt)) }
}

/**
 * A photo as it looks in the library (edits applied). `side` is the size the creation needs: when the
 * stored preview is big enough it is used (already edited and far cheaper than decoding a 48 MP HEIC).
 */
export async function loadPhoto(a: Asset, side: number): Promise<Sharp> {
  const loc = await getLocation(a.storageLocationId)
  const preview = derivativeFor(a, 'preview')
  if (preview && side <= PREVIEW.max) {
    const img = await openImage(await readStored(absPath(loc, preview)), 'image/webp').catch(() => null)
    if (img) return img
  }
  let img = await loadImage(absPath(loc, a.originalPath), a.mimeType)
  const e = a.edits ? EditsSchema.safeParse(a.edits) : null
  if (e?.success && !isIdentity(e.data)) img = await applyEdits(img, e.data, side)
  return img
}

const pad = (n: number) => String(n).padStart(2, '0')
/** "Collage_20270101_093015.jpg", in the creator's local time. */
export function creationName(prefix: string, ext: string, tzOffset: number, now = new Date()) {
  const t = new Date(now.getTime() + tzOffset * 60_000)
  const stamp = `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}_${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}`
  return `${prefix}_${stamp}.${ext}`
}

/** Store a rendered file (plain bytes or a plain temp file) as a new library item. Returns its id. */
async function save(user: User, data: Uint8Array | string, filename: string, tzOffset: number): Promise<string> {
  const loc = await getDefaultLocation()
  const path = await newStagingPath(loc)
  const w = await new EncryptWriter(path, { sha1: true, headBytes: SNIFF_BYTES }).open()
  try {
    if (typeof data === 'string') for await (const chunk of Bun.file(data).stream()) await w.write(chunk)
    else await w.write(data)
  } catch (e) {
    await w.abort().catch(() => {}); await rm(path, { force: true }); throw e
  }
  const r = await w.close()
  const out = await ingestStaged(null, user, { loc, path, size: r.size, sha1: r.sha1!, head: w.head }, { filename, tzOffset, modifiedMs: Date.now() })
  return out.body.id
}

async function tmpFile(ext: string) {
  const loc = await getDefaultLocation()
  await mkdir(absPath(loc, '.tmp'), { recursive: true })
  return absPath(loc, `.tmp/create-${randomUUID()}.${ext}`)
}

type Progress = (p: Record<string, unknown>) => Promise<void>

/** Render one creation and save it. Returns the new item's id. */
export async function runCreation(p: CreatePayload, progress: Progress): Promise<string> {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, p.ownerId)).limit(1)
  if (!user) throw new Error('The owner of this creation no longer exists')
  const photos = await ownPhotos(user.id, p.assetIds)
  let last = 0
  const step = (phase: string, lo: number, hi: number) => async (f: number) => {
    const fraction = Math.round((lo + (hi - lo) * Math.min(1, Math.max(0, f))) * 1000) / 1000
    if (fraction - last < 0.01 && f < 1) return
    last = fraction
    await progress({ phase, fraction })
  }
  await progress({ phase: 'Getting your photos', fraction: 0 })
  const tz = p.tzOffset
  let id: string
  if (p.kind === 'collage') {
    const t = collageTemplate(p.templateId, photos.length)
    if (!t) throw new Error(`No collage layout for ${photos.length} photos`)
    const load = step('Getting your photos', 0, 0.6)
    const imgs: Sharp[] = []
    for (const [i, a] of photos.entries()) { imgs.push(await loadPhoto(a, 2048)); await load((i + 1) / photos.length) }
    await progress({ phase: 'Making your collage', fraction: 0.7 })
    id = await save(user, await renderCollage(imgs, t, p.background), creationName('Collage', 'jpg', tz), tz)
  } else if (p.kind === 'remix') {
    const style = styleSpec(p.style)
    if (!style) throw new Error(`Unknown style ${p.style}`)
    if (style.model && !(await createAiReady(style.model))) throw new Error(`${style.label} needs the AI creation models, which are not downloaded yet`)
    const img = await loadPhoto(photos[0]!, style.maxSide)
    const meta = await img.clone().metadata()
    const size = styleSize(meta.width ?? style.maxSide, meta.height ?? style.maxSide, style)
    await progress({ phase: `Painting in ${style.label}`, fraction: 0.2 })
    const done = await applyStyle(style, await toRgb(img, { width: size.width, height: size.height, fit: 'fill' }))
    await progress({ phase: 'Saving', fraction: 0.9 })
    const jpg = await fromRgb(done).jpeg({ quality: 92, mozjpeg: true }).toBuffer()
    id = await save(user, jpg, creationName(`Remix_${style.label.replace(/\W+/g, '')}`, 'jpg', tz), tz)
  } else {
    const out = await tmpFile('mp4')
    try {
      if (p.kind === 'movie') {
        await renderMovie({
          photos: photos.map((a) => () => loadPhoto(a, 2048)),
          aspects: photos.map((a) => (a.width && a.height ? a.width / a.height : 4 / 3)),
          title: p.title, subtitle: p.subtitle, mood: p.mood, output: out, audioTmp: out.replace(/\.mp4$/, '.wav'),
          seed: photos.length, onProgress: step('Making your movie', 0.02, 0.95),
        })
        id = await save(user, out, creationName('Movie', 'mp4', tz), tz)
      } else if (p.kind === 'animation') {
        const load = step('Getting your photos', 0, 0.3)
        const imgs: Sharp[] = []
        for (const [i, a] of photos.entries()) { imgs.push(await loadPhoto(a, 1440)); await load((i + 1) / photos.length) }
        await renderAnimation(imgs, out, step('Making your animation', 0.3, 0.95))
        id = await save(user, out, creationName('Animation', 'mp4', tz), tz)
      } else {
        if (!(await createAiReady('depth'))) throw new Error('Cinematic photos need the AI creation models, which are not downloaded yet')
        const img = await loadPhoto(photos[0]!, 2400)
        await progress({ phase: 'Finding depth', fraction: 0.1 })
        await renderCinematic(img, out, step('Making your cinematic photo', 0.3, 0.95))
        id = await save(user, out, creationName('Cinematic', 'mp4', tz), tz)
      }
    } finally {
      await rm(out, { force: true })
    }
  }
  forgetTopics(user.id)
  await progress({ phase: 'Done', fraction: 1, resultAssetId: id })
  return id
}
