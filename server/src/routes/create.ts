import { createRoute, z } from '@hono/zod-openapi'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db, schema } from '../db'
import { currentUser, requireUser } from '../lib/auth'
import type { Ctx } from '../lib/context'
import { fail, notFound } from '../lib/errors'
import { router } from '../lib/router'
import { enqueue, hasActiveJob } from '../jobs/queue'
import { CREATE_LIMITS, createAiReady, createSettings, movieShots, ownPhotos, type CreatePayload } from '../media/create'
import { COLLAGE_TEMPLATES, collageTemplate } from '../media/create/collage'
import { createModelStatus } from '../media/create/models'
import { MOODS } from '../media/create/music'
import { STYLES, styleSpec } from '../media/create/styles'
import { dateRange as dateRangeOf, movieTopics, recentBursts } from '../media/create/suggest'
import { body, errors, json, secured } from './schemas'

/**
 * The Create tab (collages, movies, animations, cinematic photos, remixes). Each POST queues one render in
 * the background and returns a job id to follow; the finished creation is a new item in your own library.
 * Only your own photos can go in (never a partner's, never the Locked folder).
 */
export const createRoutes = router()
createRoutes.use('/create/*', requireUser)
const tags = ['Create']

/** At most this many creations waiting or rendering per person. */
const MAX_OPEN = 4

const CellSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).openapi('CollageCell')
const TemplateSchema = z.object({ id: z.string(), count: z.number().int(), cells: z.array(CellSchema).openapi({ description: 'Unit-square rectangles, left to right and top to bottom' }) }).openapi('CollageTemplate')
const StyleSchema = z.object({
  key: z.enum(['pencil', 'watercolor', 'ink', 'anime', 'dreamy']), label: z.string(), description: z.string(),
  ai: z.boolean().openapi({ description: 'Needs the AI creation models' }), available: z.boolean(),
}).openapi('RemixStyle')
const OptionsSchema = z.object({
  enabled: z.boolean().openapi({ description: 'False when an admin has switched the Create tab off' }),
  ai: z.object({
    enabled: z.boolean().openapi({ description: 'An admin switched AI creations on' }),
    ready: z.boolean().openapi({ description: 'Models downloaded and checked: cinematic photos and AI styles can be made' }),
    downloading: z.boolean(),
  }),
  templates: z.array(TemplateSchema),
  styles: z.array(StyleSchema),
  moods: z.array(z.object({ key: z.enum(['calm', 'bright', 'none']), label: z.string() })),
  limits: z.object({
    collage: z.object({ min: z.number(), max: z.number() }),
    movie: z.object({ min: z.number(), max: z.number() }),
    animation: z.object({ min: z.number(), max: z.number() }),
  }),
}).openapi('CreateOptions')

const range = ([min, max]: readonly [number, number]) => ({ min, max })

createRoutes.openapi(createRoute({
  method: 'get', path: '/create/options', tags, security: secured, summary: 'What can be made here: layouts, styles, music',
  responses: { 200: json(OptionsSchema), ...errors },
}), async (c) => {
  const s = await createSettings()
  const ready = s.enabled && (await createAiReady())
  const downloading = createModelStatus.downloading || (await hasActiveJob('create.model.download'))
  return c.json({
    enabled: s.enabled,
    ai: { enabled: s.ai, ready, downloading },
    templates: COLLAGE_TEMPLATES.map((t) => ({ id: t.id, count: t.count, cells: t.cells })),
    styles: STYLES.map((st) => ({ key: st.key, label: st.label, description: st.description, ai: !!st.model, available: s.enabled && (!st.model || ready) })),
    moods: MOODS.map((m) => ({ key: m.key, label: m.label })),
    limits: { collage: range(CREATE_LIMITS.collage), movie: range(CREATE_LIMITS.movie), animation: range(CREATE_LIMITS.animation) },
  }, 200)
})

const TopicSchema = z.object({
  kind: z.enum(['person', 'place', 'thing', 'recent']), key: z.string().openapi({ description: 'Person id, city, search words, or "recent"' }),
  label: z.string(), count: z.number().int(), coverId: z.string().uuid(),
}).openapi('MovieTopic')
const BurstSchema = z.object({
  assetIds: z.array(z.string().uuid()), coverId: z.string().uuid(), takenAt: z.string(),
}).openapi('Burst')
const SuggestionsSchema = z.object({ topics: z.array(TopicSchema), bursts: z.array(BurstSchema) }).openapi('CreateSuggestions')

createRoutes.openapi(createRoute({
  method: 'get', path: '/create/suggestions', tags, security: secured, summary: 'Movie ideas and bursts that would make an animation',
  description: 'Topics come from named people, places, things Smart search can find (when it is on) and the last month.',
  responses: { 200: json(SuggestionsSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  if (!(await createSettings()).enabled) return c.json({ topics: [], bursts: [] }, 200)
  const [topics, bursts] = await Promise.all([movieTopics(uid), recentBursts(uid)])
  return c.json({
    topics,
    bursts: bursts.map((b) => ({ assetIds: b.map((x) => x.id), coverId: b[Math.floor(b.length / 2)]!.id, takenAt: b[0]!.takenAt })),
  }, 200)
})

const Ids = (min: number, max: number) => z.array(z.string().uuid()).min(min).max(max)
const Tz = z.number().int().min(-900).max(900).optional().openapi({ description: 'Your UTC offset in minutes east of UTC, for the file name and date' })
const JobStarted = z.object({ jobId: z.number().int() }).openapi('CreateJobStarted')
const started = { 202: json(JobStarted, 'Queued'), ...errors, 409: json(z.any(), 'A photo is not ready yet'), 429: json(z.any(), 'Too many creations waiting') }

type Request = CreatePayload extends infer P ? (P extends CreatePayload ? Omit<P, 'ownerId' | 'tzOffset'> & { tzOffsetMin?: number } : never) : never
async function start(c: Ctx, p: Request) {
  const uid = currentUser(c).id
  const s = await createSettings()
  if (!s.enabled) fail(403, 'CREATE_DISABLED', 'Creations are switched off on this server')
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.jobs).where(and(eq(schema.jobs.type, 'create.render'),
    inArray(schema.jobs.status, ['queued', 'running']), sql`${schema.jobs.payload}->>'ownerId' = ${uid}`))
  if (n >= MAX_OPEN) fail(429, 'TOO_MANY_CREATIONS', 'A few creations are still being made. Try again when one is done.')
  await ownPhotos(uid, p.assetIds)
  const { tzOffsetMin, ...rest } = p
  const payload = { ...rest, ownerId: uid, tzOffset: tzOffsetMin ?? -new Date().getTimezoneOffset() } as CreatePayload
  const jobId = await enqueue('create.render', payload, { priority: 5, maxAttempts: 1 })
  return c.json({ jobId }, 202)
}

createRoutes.openapi(createRoute({
  method: 'post', path: '/create/collage', tags, security: secured, summary: 'Make a collage of 2 to 9 photos',
  request: { body: body(z.object({
    assetIds: Ids(...CREATE_LIMITS.collage).openapi({ description: 'In cell order' }),
    templateId: z.string().max(10).optional().openapi({ description: 'A layout from /create/options for this many photos; the first one if left out' }),
    background: z.enum(['white', 'black']).default('white'),
    tzOffsetMin: Tz,
  })) },
  responses: started,
}), async (c) => {
  const b = c.req.valid('json')
  const t = collageTemplate(b.templateId, new Set(b.assetIds).size)
  if (!t) fail(400, 'BAD_COUNT', 'A collage needs 2 to 9 different photos')
  return start(c, { kind: 'collage', assetIds: b.assetIds, templateId: t.id, background: b.background, tzOffsetMin: b.tzOffsetMin })
})

createRoutes.openapi(createRoute({
  method: 'post', path: '/create/movie', tags, security: secured, summary: 'Make a movie with music from chosen photos or a suggested topic',
  description: 'Send assetIds (3 to 50, in order) or a topic from /create/suggestions; for a topic the best shots are picked for you.',
  request: { body: body(z.object({
    assetIds: Ids(...CREATE_LIMITS.movie).optional(),
    topic: z.object({ kind: z.enum(['person', 'place', 'thing', 'recent']), key: z.string().min(1).max(200) }).optional(),
    title: z.string().trim().max(60).optional(),
    mood: z.enum(['calm', 'bright', 'none']).default('calm'),
    tzOffsetMin: Tz,
  })) },
  responses: started,
}), async (c) => {
  const b = c.req.valid('json')
  const uid = currentUser(c).id
  let ids = b.assetIds, subtitle: string | null = null, title = b.title
  if (!ids) {
    if (!b.topic) fail(400, 'NO_PHOTOS', 'Choose photos or a topic')
    const picked = await movieShots(uid, b.topic.kind, b.topic.key)
    if (picked.ids.length < CREATE_LIMITS.movie[0]) fail(400, 'TOO_FEW_PHOTOS', 'Not enough photos for a movie on this topic yet')
    ids = picked.ids
    subtitle = picked.subtitle
    if (!title) title = b.topic.kind === 'recent' ? 'Last month' : b.topic.kind === 'person' ? await personName(uid, b.topic.key) : b.topic.key
  } else {
    const photos = await ownPhotos(uid, ids)
    subtitle = dateRangeOf(photos.map((p) => p.takenAt))
  }
  return start(c, { kind: 'movie', assetIds: ids, title: title || 'Your movie', subtitle, mood: b.mood, tzOffsetMin: b.tzOffsetMin })
})

async function personName(uid: string, id: string) {
  const [p] = await db.select({ name: schema.people.name }).from(schema.people).where(and(eq(schema.people.id, id), eq(schema.people.ownerId, uid)))
  if (!p) notFound('Person')
  return p.name ?? 'Your movie'
}
createRoutes.openapi(createRoute({
  method: 'post', path: '/create/animation', tags, security: secured, summary: 'Turn a burst of 3 to 20 shots into a looping animation',
  request: { body: body(z.object({ assetIds: Ids(...CREATE_LIMITS.animation).openapi({ description: 'In time order' }), tzOffsetMin: Tz })) },
  responses: started,
}), async (c) => {
  const b = c.req.valid('json')
  return start(c, { kind: 'animation', assetIds: b.assetIds, tzOffsetMin: b.tzOffsetMin })
})

createRoutes.openapi(createRoute({
  method: 'post', path: '/create/cinematic', tags, security: secured, summary: 'Make a cinematic photo: a slow 3D camera move through one photo',
  request: { body: body(z.object({ assetId: z.string().uuid(), tzOffsetMin: Tz })) },
  responses: started,
}), async (c) => {
  const b = c.req.valid('json')
  if (!(await createAiReady('depth'))) fail(409, 'AI_NOT_READY', 'Cinematic photos need AI creations, which an admin has not switched on (or the models are still downloading)')
  return start(c, { kind: 'cinematic', assetIds: [b.assetId], tzOffsetMin: b.tzOffsetMin })
})

createRoutes.openapi(createRoute({
  method: 'post', path: '/create/remix', tags, security: secured, summary: 'Redraw a photo in a style (saved as a copy)',
  request: { body: body(z.object({ assetId: z.string().uuid(), style: z.enum(['pencil', 'watercolor', 'ink', 'anime', 'dreamy']), tzOffsetMin: Tz })) },
  responses: started,
}), async (c) => {
  const b = c.req.valid('json')
  const st = styleSpec(b.style)!
  if (st.model && !(await createAiReady(st.model))) fail(409, 'AI_NOT_READY', `${st.label} needs AI creations, which an admin has not switched on (or the models are still downloading)`)
  return start(c, { kind: 'remix', assetIds: [b.assetId], style: st.key, tzOffsetMin: b.tzOffsetMin })
})

const JobSchema = z.object({
  id: z.number().int(),
  kind: z.enum(['collage', 'movie', 'animation', 'cinematic', 'remix']),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  phase: z.string().nullable().openapi({ description: 'What it is doing now, for a progress line' }),
  fraction: z.number().openapi({ description: '0 to 1' }),
  resultAssetId: z.string().uuid().nullable().openapi({ description: 'The new item, once done' }),
  error: z.string().nullable(),
}).openapi('CreateJob')

createRoutes.openapi(createRoute({
  method: 'get', path: '/create/jobs/{id}', tags, security: secured, summary: 'How a creation is coming along',
  request: { params: z.object({ id: z.coerce.number().int().min(1).openapi({ param: { name: 'id', in: 'path' } }) }) },
  responses: { 200: json(JobSchema), ...errors },
}), async (c) => {
  const uid = currentUser(c).id
  const [j] = await db.select().from(schema.jobs).where(and(eq(schema.jobs.id, c.req.valid('param').id), eq(schema.jobs.type, 'create.render')))
  const p = j?.payload as CreatePayload | undefined
  if (!j || !p || p.ownerId !== uid) return notFound('Creation')
  const pr = (j.progress ?? {}) as { phase?: string; fraction?: number; resultAssetId?: string }
  const done = j.status === 'done'
  return c.json({
    id: j.id, kind: p.kind, status: j.status, phase: pr.phase ?? null,
    fraction: done ? 1 : Math.max(0, Math.min(1, pr.fraction ?? 0)),
    resultAssetId: pr.resultAssetId ?? null,
    error: j.status === 'failed' ? friendly(j.error) : null,
  }, 200)
})

/** First line of the stored error, without the "Error: " prefix and stack. */
function friendly(e: string | null) {
  const line = (e ?? '').split('\n')[0]!.replace(/^\w*Error:\s*/, '').trim()
  return line.slice(0, 300) || 'Something went wrong while making this'
}
