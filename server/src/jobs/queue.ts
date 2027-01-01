import { EventEmitter } from 'node:events'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { db, rows, schema } from '../db'
import { config } from '../config'
import { getSettings } from '../lib/settings'
import { VaultSealedError } from '../lib/vault'

export type JobRow = typeof schema.jobs.$inferSelect
export type JobContext = { job: JobRow; progress: (p: Record<string, unknown>) => Promise<void> }
type Handler = (payload: any, ctx: JobContext) => Promise<void>

/** Lanes keep long jobs (backup, storage move, video encoding) from starving thumbnail generation. */
type Lane = { types: readonly string[]; workers: () => number; limit?: () => Promise<number>; active: number }
const LANES: Record<string, Lane> = {
  media: { types: ['asset.process', 'asset.hash'], workers: () => config.workerConcurrency, active: 0 },
  video: {
    types: ['video.transcode'], workers: () => 4, active: 0,
    // Admin-controlled at runtime (Video transcoding page).
    limit: async () => Math.max(1, Math.min(4, (await getSettings()).transcode.concurrency)),
  },
  // Grid preview clips: a few seconds each, one at a time so they never crowd out thumbnails or playback.
  clips: { types: ['video.clip'], workers: () => 1, active: 0 },
  // Face grouping is a background chore on someone's home PC: exactly one worker, and it yields to
  // everything else because its jobs are queued at a negative priority.
  faces: { types: ['faces.model.download', 'faces.detect', 'faces.cluster', 'faces.backfill'], workers: () => 1, active: 0 },
  // Smart search indexing: the same rules, in its own lane so a long People sweep does not hold it up.
  smart: { types: ['smart.model.download', 'smart.embed', 'smart.backfill'], workers: () => 1, active: 0 },
  // Creations (collages, movies, remixes): one at a time, each a few seconds to a minute of CPU.
  create: { types: ['create.render', 'create.model.download'], workers: () => 1, active: 0 },
  system: { types: ['trash.purge', 'storage.move', 'backup.run', 'maintenance', 'user.delete', 'geodata.download', 'places.backfill', 'storage.dedupe', 'duo.merge', 'duo.autosave', 'vault.migrate', 'uploads.cleanup', 'livephotos.backfill', 'images.meta', 'import.run', 'clips.backfill'], workers: () => 1, active: 0 },
}

const handlers = new Map<string, Handler>()
const wake = new EventEmitter()
wake.setMaxListeners(100)
let running = false
/** Bumped on every start so loops from an earlier start (before a vault lock) exit instead of doubling up. */
let generation = 0

export const registerJob = (type: string, fn: Handler) => handlers.set(type, fn)

export async function enqueue(type: string, payload: Record<string, unknown> = {}, opts: { priority?: number; maxAttempts?: number; runAt?: Date } = {}) {
  const [job] = await db.insert(schema.jobs).values({
    type, payload, priority: opts.priority ?? 0, maxAttempts: opts.maxAttempts ?? 3, runAt: opts.runAt ?? new Date(),
  }).returning({ id: schema.jobs.id })
  wake.emit('job')
  return job.id
}

/** Queue many jobs of one type with multi-row inserts (e.g. reprocessing a whole library). */
export async function enqueueMany(type: string, payloads: Record<string, unknown>[], opts: { priority?: number; maxAttempts?: number } = {}) {
  const now = new Date()
  for (let i = 0; i < payloads.length; i += 1000) {
    await db.insert(schema.jobs).values(payloads.slice(i, i + 1000).map((payload) => ({
      type, payload, priority: opts.priority ?? 0, maxAttempts: opts.maxAttempts ?? 3, runAt: now,
    })))
  }
  if (payloads.length) wake.emit('job')
  return payloads.length
}

/** True if a job of this type is queued or running (optionally matching a payload key). */
export async function hasActiveJob(type: string) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.jobs)
    .where(and(eq(schema.jobs.type, type), inArray(schema.jobs.status, ['queued', 'running'])))
  return r.n > 0
}

async function claim(types: readonly string[]): Promise<JobRow | null> {
  const list = sql.join(types.map((t) => sql`${t}`), sql`, `)
  const r = await rows<any>(sql`
    update jobs set status = 'running', started_at = now(), attempts = attempts + 1
    where id = (
      select id from jobs where status = 'queued' and run_at <= now() and type in (${list})
      order by priority desc, id asc limit 1 for update skip locked
    ) returning id`)
  if (!r[0]) return null
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, Number(r[0].id)))
  return job ?? null
}

async function runOne(job: JobRow) {
  const handler = handlers.get(job.type)
  const ctx: JobContext = {
    job,
    progress: async (p) => { await db.update(schema.jobs).set({ progress: p }).where(eq(schema.jobs.id, job.id)) },
  }
  try {
    if (!handler) throw new Error(`No handler for job type ${job.type}`)
    await handler(job.payload, ctx)
    await db.update(schema.jobs).set({ status: 'done', finishedAt: new Date(), error: null }).where(eq(schema.jobs.id, job.id))
  } catch (e: any) {
    if (e instanceof VaultSealedError) {
      // The vault was locked mid-job: not the job's fault, run it again after the next unlock.
      await db.update(schema.jobs).set({ status: 'queued', attempts: Math.max(0, job.attempts - 1) }).where(eq(schema.jobs.id, job.id)).catch(() => {})
      return
    }
    const msg = String(e?.stack ?? e).slice(0, 4000)
    const retry = job.attempts < job.maxAttempts
    console.error(`[jobs] ${job.type}#${job.id} failed (attempt ${job.attempts}/${job.maxAttempts}): ${e?.message ?? e}`)
    await db.update(schema.jobs).set({
      status: retry ? 'queued' : 'failed', error: msg, finishedAt: retry ? null : new Date(),
      runAt: retry ? new Date(Date.now() + 15_000 * job.attempts ** 2) : undefined,
    }).where(eq(schema.jobs.id, job.id))
    if (!retry) await onFinalFailure.get(job.type)?.(job.payload, e)
  }
}

const onFinalFailure = new Map<string, (payload: any, err: unknown) => Promise<void>>()
export const onJobFailed = (type: string, fn: (payload: any, err: unknown) => Promise<void>) => onFinalFailure.set(type, fn)

async function workerLoop(lane: Lane, gen: number) {
  while (running && gen === generation) {
    let job: JobRow | null = null
    const limit = lane.limit ? await lane.limit().catch(() => 1) : Infinity
    if (lane.active < limit) {
      lane.active++
      try { job = await claim(lane.types) } catch (e) { console.error('[jobs] claim failed', e) }
      if (job) { await runOne(job); lane.active--; continue }
      lane.active--
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(done, 2000)
      function done() { clearTimeout(t); wake.off('job', done); resolve() }
      wake.once('job', done)
    })
  }
}

export async function startWorkers() {
  // Crash recovery: anything left "running" from a previous process goes back to the queue.
  await db.update(schema.jobs).set({ status: 'queued' }).where(eq(schema.jobs.status, 'running'))
  running = true
  const gen = ++generation
  for (const lane of Object.values(LANES)) for (let i = 0; i < lane.workers(); i++) void workerLoop(lane, gen)
}

export const stopWorkers = () => { running = false; wake.emit('job') }

export async function cleanupOldJobs() {
  await db.delete(schema.jobs).where(and(eq(schema.jobs.status, 'done'), lt(schema.jobs.finishedAt, new Date(Date.now() - 7 * 86400_000))))
}
