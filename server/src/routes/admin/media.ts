import { createRoute, z } from '@hono/zod-openapi'
import { audit } from '../../lib/audit'
import { router } from '../../lib/router'
import { getSettings } from '../../lib/settings'
import { enqueue, hasActiveJob } from '../../jobs/queue'
import { geoStatus, hasDataset, getIndex, placeCount } from '../../media/geocode'
import { ffmpegCaps, listGpuDevices, testAccel, vaInfo } from '../../media/video'
import { deleteAllFaceData, faceProgress, facesReady } from '../../media/faces'
import { usingTestEngine } from '../../media/faces/engine'
import { modelDir, modelReport, modelStatus } from '../../media/faces/models'
import { body, errors, json, OkSchema, secured } from '../schemas'
import { deleteAllSmartData, smartProgress, smartReady, smartVectorCount } from '../../media/smart'
import { engineStatus, usingTestSmartEngine } from '../../media/smart/engine'
import { smartModelDir, smartModelReport, smartModelStatus, smartModelsReady } from '../../media/smart/models'
import { SettingsSchema } from './system'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db, schema } from '../../db'
import { createAiReady } from '../../media/create'
import { usingTestCreateEngine } from '../../media/create/engine'
import { createModelDir, createModelReport, createModelStatus } from '../../media/create/models'

export const adminMediaRoutes = router()
const tags = ['Admin: Media']

const VaInfoSchema = z.object({ available: z.boolean(), driver: z.string().nullable(), decode: z.array(z.string()), encode: z.array(z.string()), error: z.string().nullable() }).openapi('VaInfo')
const Hardware = z.object({
  ffmpeg: z.object({ found: z.boolean(), version: z.string().nullable(), hwaccels: z.array(z.string()), encoders: z.array(z.string()) }),
  devices: z.array(z.object({
    path: z.string(), name: z.string(), vendor: z.string().nullable(), driver: z.string().nullable(), kind: z.enum(['render', 'card', 'nvidia']),
    vaapi: VaInfoSchema.nullable(),
  })),
  platform: z.string(),
}).openapi('TranscodeHardware')

adminMediaRoutes.openapi(createRoute({
  method: 'get', path: '/admin/transcode/hardware', tags, security: secured, summary: 'Detected GPUs, VAAPI capabilities and ffmpeg encoders',
  responses: { 200: json(Hardware), ...errors },
}), async (c) => {
  const [ffmpeg, devices] = await Promise.all([ffmpegCaps(), listGpuDevices()])
  const withVa = await Promise.all(devices.map(async (d) => ({ ...d, vaapi: d.kind === 'render' ? await vaInfo(d.path) : null })))
  return c.json({ ffmpeg, devices: withVa, platform: process.platform }, 200)
})

const TestResult = z.object({ ok: z.boolean(), ms: z.number(), method: z.string(), command: z.string(), log: z.string() }).openapi('TranscodeTestResult')

adminMediaRoutes.openapi(createRoute({
  method: 'post', path: '/admin/transcode/test', tags, security: secured,
  summary: 'Encode a 3-second test clip with these settings (unsaved changes are allowed) to check the GPU works',
  request: { body: body(SettingsSchema.shape.transcode.partial()) }, responses: { 200: json(TestResult), ...errors },
}), async (c) => {
  const s = { ...(await getSettings()).transcode, ...c.req.valid('json') }
  const r = await testAccel(s)
  await audit(c, 'admin.transcode.test', { details: { accel: s.accel, device: s.device, codec: s.videoCodec, ok: r.ok } })
  return c.json(r, 200)
})

const GeoStatus = z.object({
  enabled: z.boolean(), dataset: z.string(), downloaded: z.boolean(), downloading: z.boolean(), error: z.string().nullable(),
  lastDownloadAt: z.string().nullable(), places: z.number(),
}).openapi('GeocodingStatus')

adminMediaRoutes.openapi(createRoute({ method: 'get', path: '/admin/geocoding', tags, security: secured, summary: 'Offline place-name data status', responses: { 200: json(GeoStatus), ...errors } }), async (c) => {
  const { geocoding } = await getSettings()
  const downloaded = await hasDataset(geocoding.dataset)
  if (downloaded && !placeCount()) await getIndex().catch(() => null)
  return c.json({
    enabled: geocoding.enabled, dataset: geocoding.dataset, downloaded,
    downloading: geoStatus.downloading || (await hasActiveJob('geodata.download')),
    error: geoStatus.error, lastDownloadAt: geoStatus.lastDownloadAt, places: placeCount(),
  }, 200)
})

const LivePhotoBackfill = z.object({ queued: z.boolean().openapi({ description: 'False when a run is already in progress' }) }).openapi('LivePhotoBackfill')

adminMediaRoutes.openapi(createRoute({
  method: 'post', path: '/admin/live-photos/backfill', tags, security: secured,
  summary: 'Look through the library again for Live Photo halves to pair (runs once by itself after an upgrade)',
  responses: { 200: json(LivePhotoBackfill), ...errors },
}), async (c) => {
  const busy = (await hasActiveJob('livephotos.backfill')) || (await hasActiveJob('images.meta'))
  // Photos stored without their EXIF are read again first; that job then runs the pairing itself.
  if (!busy) await enqueue('images.meta', { force: true }, { priority: 2, maxAttempts: 2 })
  await audit(c, 'admin.live_photos.backfill')
  return c.json({ queued: !busy }, 200)
})

adminMediaRoutes.openapi(createRoute({ method: 'post', path: '/admin/geocoding/download', tags, security: secured, summary: 'Download (or refresh) the place-name data now', responses: { 200: json(OkSchema), ...errors } }), async (c) => {
  if (!(await hasActiveJob('geodata.download'))) await enqueue('geodata.download', {}, { priority: 3 })
  await audit(c, 'admin.geocoding.download')
  return c.json({ ok: true as const }, 200)
})

// ---------- face grouping ----------

const FaceModel = z.object({
  key: z.string(), file: z.string(), licence: z.string(), source: z.string(), bytes: z.number(),
  present: z.boolean().openapi({ description: 'Downloaded and matching its published checksum' }),
}).openapi('FaceModel')

const FaceStatus = z.object({
  enabled: z.boolean(), ready: z.boolean().openapi({ description: 'On, with both models in place' }),
  engine: z.enum(['onnx', 'test']).openapi({ description: "Which detector is loaded. 'test' is the stand-in used by the test suite and is refused in production" }),
  downloading: z.boolean(), error: z.string().nullable(), lastDownloadAt: z.string().nullable(),
  models: z.array(FaceModel), modelDir: z.string(),
  scanned: z.number(), total: z.number(), people: z.number(), faces: z.number(), unassigned: z.number(),
}).openapi('FaceStatus')

adminMediaRoutes.openapi(createRoute({
  method: 'get', path: '/admin/faces', tags, security: secured,
  summary: 'Face grouping status: models, progress and how much has been found so far',
  responses: { 200: json(FaceStatus), ...errors },
}), async (c) => {
  const { faces } = await getSettings()
  const [models, ready, p] = await Promise.all([modelReport(), facesReady(), faceProgress()])
  return c.json({
    enabled: faces.enabled, ready, engine: usingTestEngine() ? ('test' as const) : ('onnx' as const),
    downloading: modelStatus.downloading || (await hasActiveJob('faces.model.download')),
    error: modelStatus.error, lastDownloadAt: modelStatus.lastDownloadAt,
    models, modelDir: modelDir(),
    scanned: p.done, total: p.total, people: p.people, faces: p.faces, unassigned: p.unassigned,
  }, 200)
})

adminMediaRoutes.openapi(createRoute({
  method: 'post', path: '/admin/faces/rescan', tags, security: secured,
  summary: 'Look through the library again for faces (also happens by itself when the feature is switched on)',
  responses: { 200: json(LivePhotoBackfill), ...errors },
}), async (c) => {
  const busy = await hasActiveJob('faces.backfill')
  if (!busy) await enqueue('faces.backfill', {}, { priority: -5, maxAttempts: 2 })
  await audit(c, 'admin.faces.rescan')
  return c.json({ queued: !busy }, 200)
})

adminMediaRoutes.openapi(createRoute({
  method: 'post', path: '/admin/faces/delete-all', tags, security: secured,
  summary: 'Delete every face, person and face crop, for everybody',
  description: 'Irreversible. Pass keepModels to leave the downloaded model files in place.',
  request: { body: body(z.object({ keepModels: z.boolean().default(false) }).openapi('FaceDeleteAll')) },
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  await deleteAllFaceData({ models: !c.req.valid('json').keepModels })
  await audit(c, 'admin.faces.delete_all')
  return c.json({ ok: true as const }, 200)
})

// ---------- smart search ----------

const SmartStatus = z.object({
  enabled: z.boolean(), gpu: z.boolean(),
  ready: z.boolean().openapi({ description: 'On, with every model file in place' }),
  engine: z.enum(['onnx', 'test']),
  provider: z.enum(['cpu', 'cuda', 'test']).nullable().openapi({ description: 'Where the model runs right now; null until it is first used' }),
  gpuError: z.string().nullable().openapi({ description: 'Why the NVIDIA GPU could not be used (the CPU is used instead)' }),
  downloading: z.boolean(), indexing: z.boolean(), error: z.string().nullable(), lastDownloadAt: z.string().nullable(),
  models: z.array(FaceModel), modelDir: z.string(),
  indexed: z.number(), total: z.number(), vectors: z.number(),
}).openapi('SmartStatus')

adminMediaRoutes.openapi(createRoute({
  method: 'get', path: '/admin/smart', tags, security: secured,
  summary: 'Smart search status: model files, where it runs and how much of the library is indexed',
  responses: { 200: json(SmartStatus), ...errors },
}), async (c) => {
  const { smart } = await getSettings()
  const [models, ready, p, vectors, downloadJob, indexing] = await Promise.all([
    smartModelReport(), smartReady(), smartProgress(), smartVectorCount(), hasActiveJob('smart.model.download'), hasActiveJob('smart.backfill'),
  ])
  return c.json({
    enabled: smart.enabled, gpu: smart.gpu, ready, engine: usingTestSmartEngine() ? ('test' as const) : ('onnx' as const),
    provider: engineStatus.provider, gpuError: engineStatus.gpuError,
    downloading: smartModelStatus.downloading || downloadJob, indexing,
    error: smartModelStatus.error, lastDownloadAt: smartModelStatus.lastDownloadAt,
    models, modelDir: smartModelDir(),
    indexed: p.done, total: p.total, vectors,
  }, 200)
})

adminMediaRoutes.openapi(createRoute({
  method: 'post', path: '/admin/smart/rescan', tags, security: secured,
  summary: 'Index whatever is not indexed yet (also happens by itself when Smart search is switched on)',
  responses: { 200: json(LivePhotoBackfill), ...errors },
}), async (c) => {
  // Also the retry after a failed download (a model download chains into the backfill by itself).
  if (!(await smartModelsReady())) {
    const busy = await hasActiveJob('smart.model.download')
    if (!busy) await enqueue('smart.model.download', {}, { priority: -5, maxAttempts: 2 })
    await audit(c, 'admin.smart.rescan')
    return c.json({ queued: !busy }, 200)
  }
  const busy = await hasActiveJob('smart.backfill')
  if (!busy) await enqueue('smart.backfill', {}, { priority: -5, maxAttempts: 2 })
  await audit(c, 'admin.smart.rescan')
  return c.json({ queued: !busy }, 200)
})

adminMediaRoutes.openapi(createRoute({
  method: 'post', path: '/admin/smart/delete-all', tags, security: secured,
  summary: 'Delete every Smart search vector, for everybody',
  description: 'Search by content stops working until the library is indexed again. Pass keepModels to leave the downloaded model files in place.',
  request: { body: body(z.object({ keepModels: z.boolean().default(false) }).openapi('SmartDeleteAll')) },
  responses: { 200: json(OkSchema), ...errors },
}), async (c) => {
  await deleteAllSmartData({ models: !c.req.valid('json').keepModels })
  await audit(c, 'admin.smart.delete_all')
  return c.json({ ok: true as const }, 200)
})

// ---------- creations ----------

const CreateStatus = z.object({
  enabled: z.boolean(), ai: z.boolean(),
  ready: z.boolean().openapi({ description: 'AI creations on, with every model file in place' }),
  engine: z.enum(['onnx', 'test']),
  downloading: z.boolean(), error: z.string().nullable(), lastDownloadAt: z.string().nullable(),
  models: z.array(FaceModel), modelDir: z.string(),
  queued: z.number().openapi({ description: 'Creations waiting or being made right now' }),
}).openapi('CreateStatus')

adminMediaRoutes.openapi(createRoute({
  method: 'get', path: '/admin/create', tags, security: secured,
  summary: 'Creations status: AI model files and how many creations are waiting',
  responses: { 200: json(CreateStatus), ...errors },
}), async (c) => {
  const { create } = await getSettings()
  const [models, ready, downloadJob, [{ n }]] = await Promise.all([
    createModelReport(), createAiReady(), hasActiveJob('create.model.download'),
    db.select({ n: sql<number>`count(*)::int` }).from(schema.jobs).where(and(eq(schema.jobs.type, 'create.render'), inArray(schema.jobs.status, ['queued', 'running']))),
  ])
  return c.json({
    enabled: create.enabled, ai: create.ai, ready, engine: usingTestCreateEngine() ? ('test' as const) : ('onnx' as const),
    downloading: createModelStatus.downloading || downloadJob,
    error: createModelStatus.error, lastDownloadAt: createModelStatus.lastDownloadAt,
    models, modelDir: createModelDir(), queued: n,
  }, 200)
})

adminMediaRoutes.openapi(createRoute({
  method: 'post', path: '/admin/create/download', tags, security: secured,
  summary: 'Fetch the AI creation models again (after a failed download)',
  responses: { 200: json(LivePhotoBackfill), ...errors },
}), async (c) => {
  const busy = await hasActiveJob('create.model.download')
  if (!busy) await enqueue('create.model.download', {}, { priority: -5, maxAttempts: 2 })
  await audit(c, 'admin.create.download')
  return c.json({ queued: !busy }, 200)
})
