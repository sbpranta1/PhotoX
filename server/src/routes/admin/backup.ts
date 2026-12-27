import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { router } from '../../lib/router'
import { desc, eq } from 'drizzle-orm'
import { db, schema } from '../../db'
import { audit } from '../../lib/audit'
import type { AppEnv } from '../../lib/context'
import { fail, notFound } from '../../lib/errors'
import { getSettings } from '../../lib/settings'
import { checkRepository, lastBackupRun, listSnapshots, nextScheduledSlot, resticVersion } from '../../jobs/backup'
import { enqueue, hasActiveJob } from '../../jobs/queue'
import { body, errors, IdParam, json, secured } from '../schemas'

export const adminBackupRoutes = router()
const tags = ['Admin: Backup']

const Run = z.object({
  id: z.string().uuid(), trigger: z.string(), status: z.string(), summary: z.any().nullable(), startedAt: z.string(), finishedAt: z.string().nullable(),
}).openapi('BackupRun')
const runDto = (r: typeof schema.backupRuns.$inferSelect) => ({
  id: r.id, trigger: r.trigger, status: r.status, summary: r.summary ?? null, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
})

adminBackupRoutes.openapi(createRoute({
  method: 'get', path: '/admin/backup', tags, security: secured, summary: 'Backup status',
  responses: { 200: json(z.object({ resticVersion: z.string().nullable(), configured: z.boolean(), enabled: z.boolean(), running: z.boolean(), lastRun: Run.nullable(), nextRunAt: z.string().nullable() }).openapi('BackupStatus')), ...errors },
}), async (c) => {
  const { backup } = await getSettings()
  const last = await lastBackupRun()
  const configured = !!(backup.repository && backup.password)
  return c.json({
    resticVersion: await resticVersion(), configured, enabled: backup.enabled, running: await hasActiveJob('backup.run'),
    lastRun: last ? runDto(last) : null, nextRunAt: backup.enabled && configured ? nextScheduledSlot(backup).toISOString() : null,
  }, 200)
})

adminBackupRoutes.openapi(createRoute({ method: 'post', path: '/admin/backup/run', tags, security: secured, summary: 'Start a backup now', responses: { 200: json(z.object({ jobId: z.number() })), ...errors } }), async (c) => {
  if (await hasActiveJob('backup.run')) fail(409, 'BACKUP_RUNNING', 'A backup is already running')
  const jobId = await enqueue('backup.run', { trigger: 'manual' }, { maxAttempts: 1, priority: 5 })
  await audit(c, 'admin.backup.started')
  return c.json({ jobId }, 200)
})

adminBackupRoutes.openapi(createRoute({
  method: 'post', path: '/admin/backup/check', tags, security: secured, summary: 'Test the repository connection (optionally create it)',
  request: { body: body(z.object({ init: z.boolean().default(false) })) },
  responses: { 200: json(z.object({ ok: z.boolean(), initialized: z.boolean(), message: z.string() }).openapi('BackupCheck')), ...errors },
}), async (c) => {
  try {
    return c.json(await checkRepository(c.req.valid('json').init), 200)
  } catch (e: any) {
    return c.json({ ok: false, initialized: false, message: String(e?.message ?? e) }, 200)
  }
})

adminBackupRoutes.openapi(createRoute({ method: 'get', path: '/admin/backup/runs', tags, security: secured, summary: 'Backup history', responses: { 200: json(z.array(Run)), ...errors } }), async (c) => {
  const list = await db.select().from(schema.backupRuns).orderBy(desc(schema.backupRuns.startedAt)).limit(50)
  return c.json(list.map(runDto), 200)
})

adminBackupRoutes.openapi(createRoute({ method: 'get', path: '/admin/backup/runs/{id}', tags, security: secured, summary: 'Backup run with log', request: { params: IdParam }, responses: { 200: json(Run.extend({ log: z.string().nullable() })), ...errors } }), async (c) => {
  const [r] = await db.select().from(schema.backupRuns).where(eq(schema.backupRuns.id, c.req.valid('param').id))
  if (!r) notFound('Backup run')
  return c.json({ ...runDto(r!), log: r!.log }, 200)
})

adminBackupRoutes.openapi(createRoute({
  method: 'get', path: '/admin/backup/snapshots', tags, security: secured, summary: 'Snapshots in the repository',
  responses: { 200: json(z.array(z.object({ id: z.string(), time: z.string(), paths: z.array(z.string()), hostname: z.string().nullable(), sizeBytes: z.number().nullable(), files: z.number().nullable() }).openapi('BackupSnapshot'))), ...errors },
}), async (c) => {
  try { return c.json(await listSnapshots(), 200) } catch (e: any) { return fail(400, 'RESTIC_ERROR', String(e?.message ?? e)) }
})
