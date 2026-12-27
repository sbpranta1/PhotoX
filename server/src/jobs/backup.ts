import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { desc, eq } from 'drizzle-orm'
import { config } from '../config'
import { db, dbKind, schema } from '../db'
import { audit } from '../lib/audit'
import { getSettings, type BackupSettings } from '../lib/settings'
import { getLocations } from '../lib/storage'
import { writeEncryptedStream } from '../lib/cryptfile'

export function resticPath() {
  return Bun.which('restic')
}

export async function resticVersion(): Promise<string | null> {
  const bin = resticPath()
  if (!bin) return null
  const p = Bun.spawn([bin, 'version'], { stdout: 'pipe', stderr: 'ignore' })
  return (await new Response(p.stdout).text()).trim() || null
}

// Extra variables from the admin panel are for storage credentials (AWS_*, B2_*, AZURE_*, ...). These could
// instead run code or swap the binary, so they are never passed through.
const BLOCKED_ENV = /^(LD_|DYLD_|BASH_|NODE_|BUN_|PHOTOX_)|^(PATH|HOME|SHELL|ENV|IFS|GODEBUG|GOTRACEBACK|DATABASE_URL|APP_SECRET|RESTIC_PASSWORD_COMMAND|RESTIC_PASSWORD_FILE|RESTIC_REPOSITORY_FILE|RESTIC_CACHE_DIR)$/i
export function safeExtraEnv(extra: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || BLOCKED_ENV.test(k)) { console.warn(`[backup] ignoring environment variable ${k}`); continue }
    out[k] = String(v)
  }
  return out
}

function env(s: BackupSettings): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    ...safeExtraEnv(s.env),
    RESTIC_REPOSITORY: s.repository,
    RESTIC_PASSWORD: s.password,
    RESTIC_CACHE_DIR: join(config.dataDir, 'restic-cache'),
  }
}

async function restic(args: string[], s: BackupSettings, onLine?: (l: string) => void) {
  const bin = resticPath()
  if (!bin) throw new Error('restic is not installed on the server')
  const p = Bun.spawn([bin, ...args], { env: env(s), stdout: 'pipe', stderr: 'pipe' })
  const read = async (stream: ReadableStream<Uint8Array>) => {
    let all = '', buf = ''
    const dec = new TextDecoder()
    for await (const chunk of stream) {
      const t = dec.decode(chunk, { stream: true })
      all += t; buf += t
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) { onLine?.(buf.slice(0, i)); buf = buf.slice(i + 1) }
    }
    if (buf) onLine?.(buf)
    return all
  }
  const [stdout, stderr, code] = await Promise.all([read(p.stdout), read(p.stderr), p.exited])
  return { code, stdout, stderr }
}

function requireConfigured(s: BackupSettings) {
  if (!s.repository) throw new Error('Backup repository is not configured')
  if (!s.password) throw new Error('Backup repository password is not configured')
}

/** Check the repository is reachable; initialise it if it does not exist yet. */
export async function checkRepository(init = false): Promise<{ ok: boolean; initialized: boolean; message: string }> {
  const { backup } = await getSettings()
  requireConfigured(backup)
  const r = await restic(['cat', 'config', '--no-lock'], backup)
  if (r.code === 0) return { ok: true, initialized: true, message: 'Repository reachable' }
  if (!init) return { ok: false, initialized: false, message: r.stderr.trim().split('\n').slice(-3).join('\n') || 'Repository not reachable' }
  const i = await restic(['init'], backup)
  if (i.code === 0) return { ok: true, initialized: true, message: 'Repository initialised' }
  return { ok: false, initialized: false, message: i.stderr.trim() }
}

export async function listSnapshots() {
  const { backup } = await getSettings()
  requireConfigured(backup)
  const r = await restic(['snapshots', '--json', '--tag', 'photox', '--no-lock'], backup)
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'restic snapshots failed')
  return (JSON.parse(r.stdout || '[]') as any[]).map((s) => ({
    id: s.short_id ?? s.id?.slice(0, 8), time: s.time, paths: s.paths ?? [], hostname: s.hostname,
    sizeBytes: s.summary?.total_bytes_processed ?? null, files: s.summary?.total_files_processed ?? null,
  })).reverse()
}

/** libpq environment variables for a postgres:// URL (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE). */
export function pgEnv(url: string): Record<string, string> {
  const u = new URL(url)
  const out: Record<string, string> = {}
  if (u.hostname) out.PGHOST = decodeURIComponent(u.hostname)
  if (u.port) out.PGPORT = u.port
  if (u.username) out.PGUSER = decodeURIComponent(u.username)
  if (u.password) out.PGPASSWORD = decodeURIComponent(u.password)
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''))
  if (db) out.PGDATABASE = db
  const ssl = u.searchParams.get('sslmode')
  if (ssl) out.PGSSLMODE = ssl
  return out
}

async function dumpDatabase(log: (l: string) => void): Promise<string | null> {
  const dir = join(config.dataDir, 'backup')
  await mkdir(dir, { recursive: true })
  if (dbKind === 'pglite') {
    log('Embedded dev database: skipping database dump')
    return null
  }
  const pgDump = Bun.which('pg_dump')
  if (!pgDump) { log('pg_dump not found: skipping database dump'); return null }
  // The dump is encrypted as it streams out of pg_dump, so a plain copy of the database never sits on disk.
  // Restore: bun scripts/vault-decrypt.ts photox-db.dump.pxe photox-db.dump, then pg_restore.
  const file = join(dir, 'photox-db.dump.pxe')
  await rm(join(dir, 'photox-db.dump'), { force: true })
  // Connection details go in the environment, not the command line, so the password never shows up in `ps`.
  const p = Bun.spawn([pgDump, '--format=custom', '--no-owner'], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...pgEnv(config.databaseUrl) } })
  const err = new Response(p.stderr).text()
  await writeEncryptedStream(file, p.stdout as ReadableStream<Uint8Array>, { sync: true })
  if ((await p.exited) !== 0) { await rm(file, { force: true }); throw new Error(`pg_dump failed: ${await err}`) }
  log(`Database dumped (encrypted) to ${file}`)
  return dir
}

export async function runBackup(trigger: 'manual' | 'schedule') {
  const { backup } = await getSettings()
  const [run] = await db.insert(schema.backupRuns).values({ trigger }).returning()
  const logLines: string[] = []
  const log = (l: string) => { logLines.push(`[${new Date().toISOString()}] ${l}`); if (logLines.length > 400) logLines.splice(0, logLines.length - 400) }
  let summary: Record<string, unknown> | null = null
  try {
    requireConfigured(backup)
    const repo = await checkRepository(true)
    log(repo.message)
    if (!repo.ok) throw new Error(repo.message)

    const paths = (await getLocations()).map((l) => l.path)
    const excludes = ['--exclude', '.tmp', '--exclude', '.photox-write-test-*']
    if (!backup.includeThumbnails) for (const p of paths) excludes.push('--exclude', join(p, 'thumbs'), '--exclude', join(p, 'encoded'))
    if (backup.includeDatabase) {
      const dumpDir = await dumpDatabase(log)
      if (dumpDir) paths.push(dumpDir)
    }
    // The sealed OS-drive bundle from photox-sysbackup (encrypted to the vault) always goes along, so a
    // dead system disk can be rebuilt from the backup alone (README step 17).
    const sysDir = join(config.dataDir, 'backup')
    if (!paths.includes(sysDir)) {
      for (const n of ['photox-system.pxs', 'photox-system.pxs.prev']) {
        const f = join(sysDir, n)
        if (await Bun.file(f).exists()) paths.push(f)
      }
    }
    log(`Backing up: ${paths.join(', ')}`)
    const b = await restic(['backup', '--json', '--tag', 'photox', '--host', 'photox', ...excludes, ...paths], backup, (line) => {
      if (!line.startsWith('{')) { if (line.trim()) log(line); return }
      try {
        const m = JSON.parse(line)
        if (m.message_type === 'summary') summary = m
        else if (m.message_type === 'error') log(`error: ${m.error?.message ?? line}`)
      } catch { /* progress noise */ }
    })
    if (b.code !== 0 && b.code !== 3) throw new Error(`restic backup failed (exit ${b.code}): ${b.stderr.trim().split('\n').slice(-5).join('\n')}`)
    if (b.code === 3) log('Warning: some files could not be read (exit 3)')
    log('Applying retention policy')
    const r = backup.retention
    const f = await restic(['forget', '--prune', '--tag', 'photox', '--keep-daily', `${r.keepDaily}`, '--keep-weekly', `${r.keepWeekly}`,
      '--keep-monthly', `${r.keepMonthly}`, '--keep-yearly', `${r.keepYearly}`], backup)
    if (f.code !== 0) log(`forget/prune warning: ${f.stderr.trim()}`)
    await db.update(schema.backupRuns).set({ status: 'success', summary, log: logLines.join('\n'), finishedAt: new Date() }).where(eq(schema.backupRuns.id, run.id))
    await audit(null, 'backup.success', { targetType: 'backup', targetId: run.id, details: summary ?? {} })
  } catch (e: any) {
    log(`FAILED: ${e?.message ?? e}`)
    await db.update(schema.backupRuns).set({ status: 'failed', summary, log: logLines.join('\n'), finishedAt: new Date() }).where(eq(schema.backupRuns.id, run.id))
    await audit(null, 'backup.failed', { targetType: 'backup', targetId: run.id, details: { error: String(e?.message ?? e) } })
  } finally {
    await rm(join(config.dataDir, 'backup', 'photox-db.dump'), { force: true })
  }
}

export async function lastBackupRun() {
  const [r] = await db.select().from(schema.backupRuns).orderBy(desc(schema.backupRuns.startedAt)).limit(1)
  return r ?? null
}

/** Most recent scheduled slot at or before `now` (server local time). */
export function lastScheduledSlot(s: BackupSettings, now = new Date()): Date {
  const [hh, mm] = s.schedule.time.split(':').map(Number)
  const slot = new Date(now)
  slot.setHours(hh || 0, mm || 0, 0, 0)
  if (slot > now) slot.setDate(slot.getDate() - 1)
  if (s.schedule.frequency === 'weekly') while (slot.getDay() !== s.schedule.weekday) slot.setDate(slot.getDate() - 1)
  return slot
}

export function nextScheduledSlot(s: BackupSettings, now = new Date()): Date {
  const next = lastScheduledSlot(s, now)
  next.setDate(next.getDate() + (s.schedule.frequency === 'weekly' ? 7 : 1))
  return next
}
