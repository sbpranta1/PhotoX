/**
 * The daily cleanup gives back the disk space of imports left alone for 7 days, and only theirs: fills a
 * throwaway database with one import in every state, runs cleanupImports(), and checks the files and rows.
 *   bun scripts/unit-importcleanup.ts
 */
import { mkdtemp, writeFile, mkdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'photox-importcleanup-'))
process.env.PHOTOX_DATA_DIR = dir
process.env.PHOTOX_DEV_PASSPHRASE = 'import cleanup test passphrase 1'

const dbModule = await import('../src/db')
const { schema, initDb, closeDb } = dbModule
const { eq } = await import('drizzle-orm')
await initDb()
const { db } = dbModule
const { cleanupImports, PARTS_REMOVED } = await import('../src/routes/imports')

let passed = 0, failed = 0
const check = (name: string, ok: unknown, extra?: unknown) => {
  if (ok) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}`, extra ?? '') }
}

const staging = join(dir, 'staging')
const folder = join(dir, 'import-folder')
await mkdir(staging, { recursive: true })
await mkdir(folder, { recursive: true })
const [user] = await db.insert(schema.users).values({ email: 'a@family.test', name: 'A', passwordHash: 'x', role: 'user' }).returning()

const DAY = 24 * 3600_000
const ago = (days: number) => new Date(Date.now() - days * DAY)
const exists = async (p: string) => !!(await stat(p).catch(() => null))

type Status = 'uploading' | 'ready' | 'indexing' | 'importing' | 'done' | 'failed' | 'cancelled'
/** One import with a read part, an unread uploaded part and an unread part from the server folder. */
async function make(tag: string, status: Status, days: number, error: string | null = null) {
  const read = join(staging, `${tag}-read`), unread = join(staging, `${tag}-unread`), plain = join(folder, `${tag}.zip`)
  await writeFile(unread, 'part 2')
  await writeFile(plain, 'admin copy')
  const archives = [
    { name: 'takeout-001.zip', size: 6, path: read, done: true, kind: 'zip' },
    { name: 'takeout-002.zip', size: 6, path: unread, done: false, kind: 'zip' },
    { name: 'takeout-003.zip', size: 10, path: plain, done: false, kind: 'zip', plain: true },
  ]
  const finished = status === 'done' || status === 'failed' || status === 'cancelled'
  const [row] = await db.insert(schema.importSessions).values({
    userId: user!.id, source: 'google', status, archives, error, imported: 5,
    updatedAt: ago(days), finishedAt: finished ? ago(days) : null,
  }).returning()
  return { id: row!.id, unread, plain }
}
const row = async (id: string) => (await db.select().from(schema.importSessions).where(eq(schema.importSessions.id, id)))[0]

const oldUploading = await make('old-uploading', 'uploading', 8)
const oldReady = await make('old-ready', 'ready', 8)
const oldFailed = await make('old-failed', 'failed', 8, 'Damaged zip')
const oldCancelled = await make('old-cancelled', 'cancelled', 8)
const newReady = await make('new-ready', 'ready', 2)
const newFailed = await make('new-failed', 'failed', 6)
const running = await make('running', 'importing', 30)
const done = await make('done', 'done', 30)

const r = await cleanupImports()
check('two never-started imports deleted, two stopped ones freed', r.deleted === 2 && r.freed === 2, r)

check('an upload left for 8 days: its part is gone', !(await exists(oldUploading.unread)))
check('...and so is the import', !(await row(oldUploading.id)))
check('uploaded but never started for 8 days: its part is gone', !(await exists(oldReady.unread)))
check('...and so is the import', !(await row(oldReady.id)))

for (const [name, s] of [['failed', oldFailed], ['cancelled', oldCancelled]] as const) {
  const after = await row(s.id)
  const parts = (after?.archives ?? []) as { done: boolean; removed?: boolean; plain?: boolean }[]
  check(`${name} 8 days ago: the unread part is gone`, !(await exists(s.unread)))
  check(`...the import stays, with its counts`, after?.imported === 5 && after.status === name, after)
  check(`...the part is marked removed`, parts[1]?.removed === true && !parts[0]?.removed && !parts[2]?.removed, parts)
  check(`...and it says why`, after?.error?.includes(PARTS_REMOVED), after?.error)
}
check('the earlier error is kept in front of the note', (await row(oldFailed.id))?.error?.startsWith('Damaged zip'))
check('the cleanup does not make a stopped import look touched', (await row(oldFailed.id))!.updatedAt.getTime() < Date.now() - 7 * DAY)

check('uploaded 2 days ago: untouched', (await exists(newReady.unread)) && !!(await row(newReady.id)))
check('failed 6 days ago: untouched', (await exists(newFailed.unread)) && !((await row(newFailed.id))?.archives as any[])[1].removed)
check('a running import is never touched, however old', (await exists(running.unread)) && (await row(running.id))?.status === 'importing')
check('a finished import keeps its row', (await row(done.id))?.status === 'done')
const plains = [oldUploading, oldReady, oldFailed, oldCancelled, newReady, newFailed, running, done]
check('files in the server import folder are never deleted', (await Promise.all(plains.map((s) => exists(s.plain)))).every(Boolean))

const second = await cleanupImports()
check('a second run has nothing left to do', second.deleted === 0 && second.freed === 0, second)

console.log(`\n${passed} passed, ${failed} failed`)
await closeDb()
process.exit(failed ? 1 : 0)
