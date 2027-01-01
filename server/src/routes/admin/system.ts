import os from 'node:os'
import { router } from '../../lib/router'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import { config } from '../../config'
import { db, dbKind, rows, schema } from '../../db'
import { audit } from '../../lib/audit'
import { fail } from '../../lib/errors'
import { isHttps, type AppEnv } from '../../lib/context'
import { clamTarget, clamVersion } from '../../lib/clamav'
import { readMarker } from '../../lib/marker'
import { getSettings, maskedSettings, SECRET_MASK, updateSettings } from '../../lib/settings'
import { enqueue, enqueueMany } from '../../jobs/queue'
import { resticPath } from '../../jobs/backup'
import { releaseEngine } from '../../media/faces/engine'
import { releaseSmartEngine } from '../../media/smart/engine'
import { releaseCreateEngine } from '../../media/create/engine'
import { restartStreams } from '../../media/stream'
import { releaseFiles } from '../../lib/blobs'
import { metrics } from '../../lib/metrics'
import { body, errors, json, OkSchema, secured } from '../schemas'

export const adminSystemRoutes = router()

// ---------- Settings ----------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const SettingsSchema = z.object({
  server: z.object({ name: z.string().min(1).max(60), externalUrl: z.string().url().or(z.literal('')) }),
  registration: z.object({ enabled: z.boolean(), defaultQuotaBytes: z.number().int().positive().nullable() }),
  auth: z.object({
    passwordLoginEnabled: z.boolean(), mfaRequired: z.boolean(), sessionDays: z.number().int().min(1).max(365),
    google: z.object({ enabled: z.boolean(), clientId: z.string(), clientSecret: z.string(), autoLinkByEmail: z.boolean() }),
  }),
  library: z.object({ trashRetentionDays: z.number().int().min(1).max(365) }),
  backup: z.object({
    enabled: z.boolean(), repository: z.string(), password: z.string(), env: z.record(z.string(), z.string()),
    schedule: z.object({ frequency: z.enum(['daily', 'weekly']), time: hhmm, weekday: z.number().int().min(0).max(6) }),
    retention: z.object({ keepDaily: z.number().int().min(0), keepWeekly: z.number().int().min(0), keepMonthly: z.number().int().min(0), keepYearly: z.number().int().min(0) }),
    includeDatabase: z.boolean(), includeThumbnails: z.boolean(),
  }),
  transcode: z.object({
    policy: z.enum(['disabled', 'required', 'optimal', 'all']),
    videoCodec: z.enum(['h264', 'hevc']),
    resolution: z.enum(['480', '720', '1080', '1440', '2160', 'original']),
    quality: z.number().int().min(0).max(51),
    preset: z.enum(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow']),
    maxBitrate: z.string().regex(/^(\d+(\.\d+)?[kKmM]?)?$/, 'Use a number like 8M or 4000k'),
    audioBitrate: z.string().regex(/^\d+[kK]$/, 'Use a value like 128k'),
    threads: z.number().int().min(0).max(64),
    concurrency: z.number().int().min(1).max(4),
    tonemap: z.enum(['hable', 'reinhard', 'mobius', 'disabled']),
    accel: z.enum(['none', 'vaapi', 'qsv', 'nvenc', 'amf', 'v4l2m2m']),
    device: z.string().max(200),
    hwDecode: z.boolean(),
    fallbackToSoftware: z.boolean(),
  }),
  map: z.object({
    enabled: z.boolean(),
    provider: z.enum(['osm', 'google']),
    tileUrl: z.string().min(1).max(500),
    attribution: z.string().max(500),
    google: z.object({
      apiKey: z.string().trim().max(200).regex(/^[A-Za-z0-9_-]*$/, 'An API key has only letters, digits, - and _'),
      mapId: z.string().trim().max(100).regex(/^[A-Za-z0-9_-]*$/, 'A Map ID has only letters, digits, - and _'),
      mapType: z.enum(['roadmap', 'satellite', 'hybrid', 'terrain']),
    }),
  }),
  geocoding: z.object({ enabled: z.boolean(), dataset: z.enum(['cities500', 'cities1000', 'cities5000', 'cities15000']) }),
  faces: z.object({ enabled: z.boolean() }),
  smart: z.object({ enabled: z.boolean(), gpu: z.boolean().openapi({ description: 'Try the NVIDIA GPU first (needs a CUDA build); falls back to the CPU' }) }),
  create: z.object({
    enabled: z.boolean().openapi({ description: 'Show the Create tab (collages, movies, animations, remixes)' }),
    ai: z.boolean().openapi({ description: 'Cinematic photos and AI remix styles: downloads about 50 MB of models on enable' }),
  }),
  sharing: z.object({ publicLinksEnabled: z.boolean(), maxLinkDays: z.number().int().min(1).max(3650).nullable(), duoEnabled: z.boolean() }),
  security: z.object({
    virusScan: z.enum(['off', 'warn', 'enforce']),
    // ClamAV handles at most about 2 GB per stream (StreamMaxLength in deploy/clamd.conf).
    scanMaxMB: z.number().int().min(1).max(2000),
    maxImageMegapixels: z.number().int().min(10).max(5000),
  }),
  import: z.object({ folderEnabled: z.boolean(), folderPath: z.string().trim().max(500) }),
  legal: z.object({ operatorName: z.string().trim().max(100), contactEmail: z.string().trim().toLowerCase().email().max(254).or(z.literal('')) }),
}).openapi('Settings')

const SettingsPatch = z.object({
  server: SettingsSchema.shape.server.partial().optional(),
  registration: SettingsSchema.shape.registration.partial().optional(),
  auth: SettingsSchema.shape.auth.extend({ google: SettingsSchema.shape.auth.shape.google.partial().optional() }).partial().optional(),
  library: SettingsSchema.shape.library.partial().optional(),
  backup: SettingsSchema.shape.backup.extend({
    schedule: SettingsSchema.shape.backup.shape.schedule.partial().optional(),
    retention: SettingsSchema.shape.backup.shape.retention.partial().optional(),
  }).partial().optional(),
  transcode: SettingsSchema.shape.transcode.partial().optional(),
  map: SettingsSchema.shape.map.extend({ google: SettingsSchema.shape.map.shape.google.partial().optional() }).partial().optional(),
  geocoding: SettingsSchema.shape.geocoding.partial().optional(),
  faces: SettingsSchema.shape.faces.partial().optional(),
  smart: SettingsSchema.shape.smart.partial().optional(),
  create: SettingsSchema.shape.create.partial().optional(),
  sharing: SettingsSchema.shape.sharing.partial().optional(),
  security: SettingsSchema.shape.security.partial().optional(),
  import: SettingsSchema.shape.import.partial().optional(),
  legal: SettingsSchema.shape.legal.partial().optional(),
}).openapi('SettingsPatch')

export { SettingsSchema }

adminSystemRoutes.openapi(createRoute({ method: 'get', path: '/admin/settings', tags: ['Admin: Settings'], security: secured, summary: 'Server settings (secrets masked)', responses: { 200: json(SettingsSchema), ...errors } }),
  async (c) => c.json(maskedSettings(await getSettings()), 200))

adminSystemRoutes.openapi(createRoute({
  method: 'patch', path: '/admin/settings', tags: ['Admin: Settings'], security: secured, summary: 'Update settings (send only what changed; "********" keeps a secret)',
  request: { body: body(SettingsPatch) }, responses: { 200: json(SettingsSchema), ...errors },
}), async (c) => {
  const patch = c.req.valid('json')
  if (patch.map) {
    const cur = (await getSettings()).map
    const enabled = patch.map.enabled ?? cur.enabled
    const provider = patch.map.provider ?? cur.provider
    const key = patch.map.google?.apiKey ?? cur.google.apiKey
    if (enabled && provider === 'google' && !key) fail(400, 'GOOGLE_MAPS_KEY_REQUIRED', 'Google Maps needs an API key. Add one, or choose OpenStreetMap.')
  }
  const before = await getSettings()
  const facesWere = before.faces.enabled
  const smartWas = before.smart
  const createAiWas = before.create.ai
  const next = await updateSettings(patch)
  // Videos being watched right now switch to the new GPU/quality from their next segment.
  if (patch.transcode) restartStreams()
  if (patch.faces?.enabled !== undefined && patch.faces.enabled !== facesWere) {
    // Switching on fetches the models (which then kicks off the first sweep); switching off just stops,
    // leaving what was found alone until someone presses "Delete all face data".
    if (patch.faces.enabled) await enqueue('faces.model.download', {}, { priority: -5, maxAttempts: 2 })
    else await releaseEngine()
  }
  if (patch.smart?.enabled !== undefined && patch.smart.enabled !== smartWas.enabled) {
    // Same pattern as People: on = fetch the model, which then indexes the library; off = stop and unload.
    if (patch.smart.enabled) await enqueue('smart.model.download', {}, { priority: -5, maxAttempts: 2 })
    else await releaseSmartEngine()
  } else if (patch.smart?.gpu !== undefined && patch.smart.gpu !== smartWas.gpu) {
    // Loaded again on the next photo or search, on the newly chosen device.
    await releaseSmartEngine()
  }
  if (patch.create?.ai !== undefined && patch.create.ai !== createAiWas) {
    if (patch.create.ai) await enqueue('create.model.download', {}, { priority: -5, maxAttempts: 2 })
    else await releaseCreateEngine()
  }
  const changed: Record<string, any> = structuredClone(Object.fromEntries(Object.entries(maskedSettings(next)).filter(([k]) => k in patch)))
  // The Maps key is not masked in settings (browsers need it), but it has no place in the audit log.
  if (changed.map?.google?.apiKey) changed.map.google.apiKey = SECRET_MASK
  await audit(c, 'admin.settings.updated', { details: { sections: Object.keys(patch), values: changed } })
  return c.json(maskedSettings(next), 200)
})

// ---------- Live usage ----------

const nn = z.number().nullable()
const AdminMetrics = z.object({
  at: z.string(),
  cpu: z.object({ percent: z.number(), cores: z.array(z.number()), count: z.number(), model: z.string(), loadAvg: z.array(z.number()), tempC: nn }),
  memory: z.object({
    totalBytes: z.number(), availableBytes: z.number(), usedBytes: z.number(), percent: z.number(), swapTotalBytes: z.number(), swapUsedBytes: z.number(),
    processRssBytes: z.number().openapi({ description: 'The PhotoX server process' }), containerBytes: nn.openapi({ description: 'The whole PhotoX container (Docker), page cache included' }),
  }),
  gpus: z.array(z.object({
    id: z.string(), name: z.string(), vendor: z.string(), source: z.enum(['nvidia-smi', 'sysfs']),
    percent: nn, encoderPercent: nn, decoderPercent: nn, memoryUsedBytes: nn, memoryTotalBytes: nn, tempC: nn, powerW: nn,
  })),
  streams: z.array(z.object({
    assetId: z.string(), quality: z.string(), method: z.string().nullable(), state: z.enum(['paused', 'converting', 'failed', 'idle']),
    segment: z.number(), segments: z.number(), idleSec: z.number(),
  })).openapi({ description: 'Videos being converted for someone watching right now' }),
}).openapi('AdminMetrics')

adminSystemRoutes.openapi(createRoute({
  method: 'get', path: '/admin/metrics', tags: ['Admin: System'], security: secured, summary: 'Live CPU, memory and GPU usage, and videos converting right now',
  responses: { 200: json(AdminMetrics), ...errors },
}), async (c) => c.json(await metrics(), 200))

// ---------- Stats ----------

const Stats = z.object({
  users: z.object({ total: z.number(), active: z.number(), admins: z.number() }),
  library: z.object({ photos: z.number(), videos: z.number(), bytes: z.number(), inTrash: z.number(), processing: z.number(), failed: z.number(), favorites: z.number(), albums: z.number() }),
  uploadsByDay: z.array(z.object({ date: z.string(), count: z.number(), bytes: z.number() })),
  jobs: z.object({ queued: z.number(), running: z.number(), failed: z.number() }),
  database: z.object({ kind: z.string(), sizeBytes: z.number() }),
  system: z.object({
    hostname: z.string(), platform: z.string(), release: z.string(), arch: z.string(), cpus: z.number(), cpuModel: z.string(),
    loadAvg: z.array(z.number()), memTotal: z.number(), memFree: z.number(), uptimeSec: z.number(), processUptimeSec: z.number(),
    runtime: z.string(), version: z.string(), timezone: z.string(), ffmpeg: z.boolean(), restic: z.boolean(),
  }),
}).openapi('AdminStats')

adminSystemRoutes.openapi(createRoute({ method: 'get', path: '/admin/stats', tags: ['Admin: System'], security: secured, summary: 'Dashboard numbers', responses: { 200: json(Stats), ...errors } }), async (c) => {
  const [u] = await rows<any>(sql`select count(*)::int total, count(*) filter (where status='active')::int active, count(*) filter (where role='admin')::int admins from users`)
  const [l] = await rows<any>(sql`select
      count(*) filter (where type='image' and deleted_at is null)::int photos,
      count(*) filter (where type='video' and deleted_at is null)::int videos,
      coalesce(sum(size_bytes),0)::float8 bytes,
      count(*) filter (where deleted_at is not null)::int in_trash,
      count(*) filter (where status='processing')::int processing,
      count(*) filter (where status='failed')::int failed,
      count(*) filter (where is_favorite)::int favorites
    from assets`)
  const [al] = await rows<any>(sql`select count(*)::int n from albums`)
  const days = await rows<any>(sql`select to_char(created_at, 'YYYY-MM-DD') d, count(*)::int n, coalesce(sum(size_bytes),0)::float8 b
    from assets where created_at > now() - interval '30 days' group by 1 order by 1`)
  const [j] = await rows<any>(sql`select count(*) filter (where status='queued')::int queued, count(*) filter (where status='running')::int running, count(*) filter (where status='failed')::int failed from jobs`)
  const [dbs] = await rows<any>(sql`select pg_database_size(current_database())::float8 s`)
  const cpus = os.cpus()
  return c.json({
    users: { total: u.total, active: u.active, admins: u.admins },
    library: { photos: l.photos, videos: l.videos, bytes: Number(l.bytes), inTrash: l.in_trash, processing: l.processing, failed: l.failed, favorites: l.favorites, albums: al.n },
    uploadsByDay: days.map((d) => ({ date: d.d, count: d.n, bytes: Number(d.b) })),
    jobs: { queued: j.queued, running: j.running, failed: j.failed },
    database: { kind: dbKind, sizeBytes: Number(dbs.s) },
    system: {
      hostname: os.hostname(), platform: os.platform(), release: os.release(), arch: os.arch(), cpus: cpus.length, cpuModel: cpus[0]?.model ?? 'unknown',
      loadAvg: os.loadavg(), memTotal: os.totalmem(), memFree: os.freemem(), uptimeSec: Math.round(os.uptime()), processUptimeSec: Math.round(process.uptime()),
      runtime: `Bun ${Bun.version}`, version: config.version, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ffmpeg: !!Bun.which('ffmpeg'), restic: !!resticPath(),
    },
  }, 200)
})

// ---------- Jobs ----------

const JobSchema = z.object({
  id: z.number(), type: z.string(), status: z.string(), attempts: z.number(), maxAttempts: z.number(), progress: z.any().nullable(),
  error: z.string().nullable(), payload: z.any(), createdAt: z.string(), startedAt: z.string().nullable(), finishedAt: z.string().nullable(),
}).openapi('Job')
const jobDto = (j: typeof schema.jobs.$inferSelect) => ({
  id: j.id, type: j.type, status: j.status, attempts: j.attempts, maxAttempts: j.maxAttempts, progress: j.progress ?? null, error: j.error?.split('\n')[0] ?? null,
  payload: j.payload, createdAt: j.createdAt.toISOString(), startedAt: j.startedAt?.toISOString() ?? null, finishedAt: j.finishedAt?.toISOString() ?? null,
})

adminSystemRoutes.openapi(createRoute({
  method: 'get', path: '/admin/jobs', tags: ['Admin: System'], security: secured, summary: 'Background job queue',
  responses: { 200: json(z.object({ counts: z.array(z.object({ type: z.string(), status: z.string(), count: z.number() })), active: z.array(JobSchema), failed: z.array(JobSchema) }).openapi('JobsOverview')), ...errors },
}), async (c) => {
  const counts = await db.select({ type: schema.jobs.type, status: schema.jobs.status, count: sql<number>`count(*)::int` }).from(schema.jobs).groupBy(schema.jobs.type, schema.jobs.status)
  const active = await db.select().from(schema.jobs).where(inArray(schema.jobs.status, ['running', 'queued'])).orderBy(desc(schema.jobs.priority), schema.jobs.id).limit(50)
  const failed = await db.select().from(schema.jobs).where(eq(schema.jobs.status, 'failed')).orderBy(desc(schema.jobs.finishedAt)).limit(50)
  return c.json({ counts, active: active.map(jobDto), failed: failed.map(jobDto) }, 200)
})

adminSystemRoutes.openapi(createRoute({ method: 'post', path: '/admin/jobs/retry-failed', tags: ['Admin: System'], security: secured, summary: 'Retry all failed jobs', responses: { 200: json(z.object({ affected: z.number() })), ...errors } }), async (c) => {
  const r = await db.update(schema.jobs).set({ status: 'queued', attempts: 0, error: null, runAt: new Date(), finishedAt: null }).where(eq(schema.jobs.status, 'failed')).returning({ id: schema.jobs.id })
  if (r.length) await enqueue('maintenance', {}, { priority: -5 })
  return c.json({ affected: r.length }, 200)
})

adminSystemRoutes.openapi(createRoute({ method: 'post', path: '/admin/jobs/clear-failed', tags: ['Admin: System'], security: secured, summary: 'Forget failed jobs', responses: { 200: json(z.object({ affected: z.number() })), ...errors } }), async (c) => {
  const r = await db.delete(schema.jobs).where(eq(schema.jobs.status, 'failed')).returning({ id: schema.jobs.id })
  return c.json({ affected: r.length }, 200)
})

adminSystemRoutes.openapi(createRoute({
  method: 'post', path: '/admin/jobs/reprocess', tags: ['Admin: System'], security: secured,
  summary: 'Regenerate thumbnails/metadata. "clear-encoded" deletes video copies made by older versions (videos are now converted while watching).',
  request: { body: body(z.object({ scope: z.enum(['missing', 'failed', 'all', 'clear-encoded', 'transcode', 'hashes', 'places']) })) }, responses: { 200: json(z.object({ affected: z.number() })), ...errors },
}), async (c) => {
  const scope = c.req.valid('json').scope
  const a = schema.assets
  let count = 0
  if (scope === 'clear-encoded' || scope === 'transcode') {
    // 'transcode' is the old name: re-encoding everything is gone, so both just remove the stored copies.
    const list = await db.select({ id: a.id, loc: a.storageLocationId, rel: a.encodedVideoPath }).from(a).where(isNotNull(a.encodedVideoPath))
    if (list.length) await db.update(a).set({ encodedVideoPath: null }).where(isNotNull(a.encodedVideoPath))
    const byLoc = new Map<string, string[]>()
    for (const x of list) byLoc.set(x.loc, [...(byLoc.get(x.loc) ?? []), x.rel!])
    let freed = 0
    for (const [loc, rels] of byLoc) freed += await releaseFiles(loc, rels)
    count = list.length
    await audit(c, 'admin.video.clear-encoded', { details: { count, freedBytes: freed } })
  } else if (scope === 'hashes') {
    const list = await db.select({ id: a.id }).from(a).where(and(eq(a.type, 'image'), isNull(a.phash), eq(a.status, 'ready')))
    await enqueueMany('asset.hash', list.map((x) => ({ assetId: x.id })), { priority: 1 })
    count = list.length
  } else if (scope === 'places') {
    const [r] = await rows<any>(sql`select count(*)::int n from assets where latitude is not null`)
    await enqueue('places.backfill', { all: true }, { priority: 1 })
    count = r.n
  } else {
    const where = scope === 'all' ? undefined : scope === 'failed' ? eq(a.status, 'failed') : isNull(a.thumbPath)
    const list = await db.select({ id: a.id }).from(a).where(where)
    await enqueueMany('asset.process', list.map((x) => ({ assetId: x.id })), { priority: 1 })
    count = list.length
  }
  await audit(c, 'admin.jobs.reprocess', { details: { scope, count } })
  return c.json({ affected: count }, 200)
})

// ---------- Audit log ----------

const AuditEntry = z.object({
  id: z.number(), action: z.string(), userId: z.string().nullable(), userName: z.string().nullable(), userEmail: z.string().nullable(),
  targetType: z.string().nullable(), targetId: z.string().nullable(), details: z.any().nullable(), ip: z.string().nullable(), createdAt: z.string(),
}).openapi('AuditEntry')

adminSystemRoutes.openapi(createRoute({
  method: 'get', path: '/admin/audit', tags: ['Admin: System'], security: secured, summary: 'Security & admin activity log',
  request: { query: z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), before: z.coerce.number().int().optional(), action: z.string().optional() }) },
  responses: { 200: json(z.array(AuditEntry)), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const a = schema.auditLog
  const list = await db.select({ e: a, name: schema.users.name, email: schema.users.email }).from(a).leftJoin(schema.users, eq(schema.users.id, a.userId))
    .where(and(q.before ? lt(a.id, q.before) : undefined, q.action ? sql`${a.action} like ${q.action + '%'}` : undefined))
    .orderBy(desc(a.id)).limit(q.limit)
  return c.json(list.map(({ e, name, email }) => ({
    id: e.id, action: e.action, userId: e.userId, userName: name, userEmail: email, targetType: e.targetType, targetId: e.targetId,
    details: e.details ?? null, ip: e.ip, createdAt: e.createdAt.toISOString(),
  })), 200)
})

export { OkSchema }

// ---------- Security status ----------

const SecurityStatus = z.object({
  scanner: z.object({
    configured: z.boolean().openapi({ description: 'CLAMAV_HOST is set' }),
    address: z.string().nullable(),
    reachable: z.boolean(),
    version: z.string().nullable(),
    error: z.string().nullable(),
  }),
  filesEncrypted: z.boolean().openapi({ description: 'False while files from before v0.5 are still being encrypted' }),
  https: z.boolean().openapi({ description: 'This request arrived over HTTPS (directly or through the tunnel)' }),
  trustCloudflare: z.boolean(),
  listen: z.string(),
}).openapi('SecurityStatus')

adminSystemRoutes.openapi(createRoute({
  method: 'get', path: '/admin/security', tags: ['Admin: Settings'], security: secured, summary: 'Virus scanner and encryption status',
  responses: { 200: json(SecurityStatus), ...errors },
}), async (c) => {
  const t = clamTarget()
  let version: string | null = null, error: string | null = null
  if (t) {
    try { version = (await clamVersion(t)) || null } catch (e: any) { error = `Cannot reach ClamAV at ${t.host}:${t.port}: ${e?.message ?? e}` }
  }
  const marker = await readMarker()
  return c.json({
    scanner: { configured: !!t, address: t ? `${t.host}:${t.port}` : null, reachable: !!version, version, error },
    filesEncrypted: !!marker?.filesEncrypted,
    https: isHttps(c), trustCloudflare: config.trustCloudflare, listen: `${config.host}:${config.port}`,
  }, 200)
})
