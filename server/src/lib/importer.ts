/**
 * Importing an old library: Google Takeout archives, an Apple "copy of your data", or any folder or zip of
 * photos. Runs as one background job per import session so a 2 TB Takeout survives restarts.
 *
 * Two phases, because Takeout splits a library across up to 50 GB parts and a photo's sidecar often lands
 * in a different part than the photo:
 *
 *   indexing   read every sidecar/CSV in every archive of the session and build one index of
 *              dates, places, captions, favourites and album membership, keyed by file name
 *   importing  stream each media file out of its archive into the normal ingest path (sniff, ClamAV,
 *              quota, SHA-1 dedupe, Live Photo pairing) and then apply what the index knows
 *
 * The runner checkpoints after every file (archive number plus the last entry finished), so a restart
 * resumes instead of re-importing, and it stops promptly when the session is cancelled.
 */
import { and, eq, sql } from 'drizzle-orm'
import { EventEmitter } from 'node:events'
import { rm } from 'node:fs/promises'
import { db, schema } from '../db'
import type { ImportSession, StorageLocation, User } from '../db/schema'
import { detectMedia } from '../media/mime'
import { SNIFF_BYTES } from '../media/sniff'
import {
  editedOriginal, folderRole, isAlbumMetadata, isDeletedFolder, isPhotoDetailsCsv, parseAlbumCsv,
  parseAlbumMetadata, parsePhotoDetailsCsv, parsePhotoSidecar, sidecarTarget, type SidecarMeta,
} from '../media/importmeta'
import { archiveKind, readSidecar, walkArchive, type ArchiveEntry, type ArchiveKind } from './archive'
import { EncryptWriter } from './cryptfile'
import { ingestStaged, newStagingPath } from './ingest'
import { getDefaultLocation } from './storage'

/** One uploaded part (or one file in the server import folder). */
export type ImportArchive = {
  name: string; size: number; path: string; done: boolean; kind: ArchiveKind
  /** Read straight off disk from the server import folder (so it is never deleted afterwards). */
  plain?: boolean
  /** The part was deleted by the 7-day cleanup before it was read (routes/imports.ts cleanupImports). */
  removed?: boolean
}
export type ImportIssue = { file: string; reason: string }
export type ImportCursor = { archive: number; after: string | null }

/** Everything the sidecars said, keyed by lower-cased file name so parts and folders all agree. */
export type ImportIndex = {
  meta: Record<string, SidecarMeta>
  /** Sidecar names that were cut short: the media name starts with one of these. Longest match wins. */
  partial: string[]
  /** album title -> description */
  albumInfo: Record<string, string | null>
  albums: Record<string, string[]>
  /** Folders whose photos go straight to the archive, or are not imported at all. */
  archivedDirs: string[]
  skippedDirs: string[]
  /** Set when the library had more sidecars than MAX_INDEX: the rest import without their Google details. */
  metaCapped?: boolean
}

const ISSUE_CAP = 500
/** A library bigger than this has to be imported in several sessions; the index has to fit in one row. */
const MAX_INDEX = 400_000

export const emptyIndex = (): ImportIndex => ({ meta: {}, partial: [], albumInfo: {}, albums: {}, archivedDirs: [], skippedDirs: [] })

const archives = (s: ImportSession) => (s.archives as ImportArchive[] | null) ?? []
const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const lower = (s: string) => s.toLowerCase()

/** Progress snapshots for the SSE stream: one event per write, so clients see every step. */
export const importEvents = new EventEmitter()
importEvents.setMaxListeners(200)

/** Cancellation asked for while the job is running (the job also re-reads the row, this is just quicker). */
const cancelled = new Set<string>()
export const askCancel = (id: string) => cancelled.add(id)

export function lookupMeta(index: ImportIndex, filename: string): SidecarMeta | undefined {
  const key = lower(filename)
  const exact = index.meta[key]
  if (exact) return exact
  let best = ''
  for (const p of index.partial) if (key.startsWith(p) && p.length > best.length) best = p
  return best ? index.meta[best] : undefined
}

type Patch = Partial<Pick<ImportSession, 'status' | 'phase' | 'currentFile' | 'total' | 'imported' | 'duplicates' | 'skipped' | 'failed'
  | 'bytesDone' | 'bytesTotal' | 'error' | 'startedAt' | 'finishedAt'>> & { archives?: ImportArchive[]; cursor?: ImportCursor; index?: ImportIndex; issues?: ImportIssue[] }

async function save(id: string, patch: Patch): Promise<void> {
  const [row] = await db.update(schema.importSessions).set({ ...patch, updatedAt: new Date() } as never)
    .where(eq(schema.importSessions.id, id)).returning()
  if (row) importEvents.emit(id, row)
}

/** The whole run in numbers, as the API and the progress bar see it. */
export function snapshot(s: ImportSession) {
  const list = archives(s)
  const done = ['done', 'failed', 'cancelled'].includes(s.status)
  const bytesTotal = Number(s.bytesTotal) || list.reduce((n, a) => n + a.size, 0)
  return {
    id: s.id, source: s.source, status: s.status, phase: s.phase, currentFile: s.currentFile,
    archives: list.map((a) => ({ name: a.name, size: a.size, done: a.done })),
    total: s.total, imported: s.imported, duplicates: s.duplicates, skipped: s.skipped, failed: s.failed,
    bytesDone: Number(s.bytesDone), bytesTotal,
    issues: ((s.issues as ImportIssue[] | null) ?? []).length, issuesTruncated: s.issuesTruncated,
    error: s.error, finished: done,
    startedAt: s.startedAt?.toISOString() ?? null, finishedAt: s.finishedAt?.toISOString() ?? null,
    createdAt: s.createdAt.toISOString(),
  }
}
export type ImportStatus = ReturnType<typeof snapshot>

// ---------------------------------------------------------------- indexing

type DirInfo = { hasMeta: boolean; title?: string; description?: string }

/** Read every sidecar in every archive and turn it into one index. */
async function buildIndex(s: ImportSession, beat: (file: string) => Promise<void>): Promise<ImportIndex> {
  const index = emptyIndex()
  if (s.source === 'generic') return index
  let metaCount = 0
  // Keep the index (held in memory and saved in one row) bounded however large or hostile the archive is.
  const putMeta = (key: string, meta: ImportIndex['meta'][string]) => {
    if (key in index.meta) { index.meta[key] = meta; return true }
    if (metaCount >= MAX_INDEX) { index.metaCapped = true; return false }
    index.meta[key] = meta
    metaCount++
    return true
  }
  const dirs = new Map<string, DirInfo>()
  const mediaDirs = new Map<string, string[]>()
  const appleAlbums: { title: string; names: string[] }[] = []
  let indexed = 0

  for (const a of archives(s)) {
    await walkArchive(a, a.kind, a.name, async (e) => {
      if (isCancelled(s.id)) return false
      const dir = dirOf(e.path)
      if (!dirs.has(dir)) dirs.set(dir, { hasMeta: false })
      const n = e.name
      if (s.source === 'google') {
        if (isAlbumMetadata(n)) {
          const text = await readSidecar(e)
          const m = text ? parseAlbumMetadata(text) : null
          dirs.set(dir, { hasMeta: true, title: m?.title, description: m?.description })
          return
        }
        if (/\.json$/i.test(n)) {
          const target = sidecarTarget(n)
          const text = target ? await readSidecar(e) : null
          const meta = text ? parsePhotoSidecar(text) : null
          if (target && meta) {
            const key = lower(target.name)
            if (!putMeta(key, meta)) return
            if (target.truncated && !index.partial.includes(key)) index.partial.push(key)
            if (++indexed % 2000 === 0) await beat(e.path)
          }
          return
        }
      } else if (s.source === 'apple') {
        if (isPhotoDetailsCsv(n)) {
          const text = await readSidecar(e)
          if (text) for (const [k, v] of parsePhotoDetailsCsv(text)) if (!putMeta(k, v)) break
          await beat(e.path)
          return
        }
        if (/\.csv$/i.test(n)) {
          const text = await readSidecar(e)
          if (text) appleAlbums.push({ title: n.replace(/\.csv$/i, '').trim(), names: parseAlbumCsv(text) })
          return
        }
      }
      if (!detectMedia(n)) return
      if (mediaDirs.size < MAX_INDEX) {
        const key = lower(n)
        const seen = mediaDirs.get(key)
        if (!seen) mediaDirs.set(key, [dir])
        else if (seen.length < 4 && !seen.includes(dir)) seen.push(dir)
      }
      return
    })
  }

  if (s.source === 'google') {
    for (const [dir, info] of dirs) {
      const name = dir.split('/').pop() ?? ''
      const role = folderRole(name, info.hasMeta)
      if (role === 'trash') index.skippedDirs.push(dir)
      else if (role === 'archive') index.archivedDirs.push(dir)
      else if (role === 'album' && dir) index.albumInfo[info.title || name] = info.description ?? null
    }
    for (const [key, list] of mediaDirs) {
      const titles = list.map((d) => {
        const info = dirs.get(d)
        const name = d.split('/').pop() ?? ''
        return info && folderRole(name, info.hasMeta) === 'album' && d ? info.title || name : null
      }).filter((t): t is string => !!t)
      if (titles.length) index.albums[key] = [...new Set(titles)]
    }
  } else if (s.source === 'apple') {
    for (const al of appleAlbums) {
      if (isDeletedFolder(al.title)) { for (const n of al.names) (index.meta[lower(n)] ??= {}).trashed = true; continue }
      index.albumInfo[al.title] = null
      for (const n of al.names) (index.albums[lower(n)] ??= []).push(al.title)
    }
    for (const [dir] of dirs) if (isDeletedFolder(dir.split('/').pop() ?? '')) index.skippedDirs.push(dir)
  }
  return index
}

// ---------------------------------------------------------------- importing

const isCancelled = (id: string) => cancelled.has(id)

async function stillRunning(id: string): Promise<boolean> {
  if (isCancelled(id)) return false
  const [r] = await db.select({ status: schema.importSessions.status }).from(schema.importSessions).where(eq(schema.importSessions.id, id))
  if (!r || r.status === 'cancelled') { cancelled.add(id); return false }
  return true
}

/** Make sure the album exists (by title, for this user) and put the asset in it. */
async function addToAlbum(userId: string, title: string, description: string | null, assetId: string) {
  const [existing] = await db.select({ id: schema.albums.id }).from(schema.albums)
    .where(and(eq(schema.albums.ownerId, userId), eq(schema.albums.title, title))).limit(1)
  let albumId = existing?.id
  if (!albumId) {
    const [a] = await db.insert(schema.albums).values({ ownerId: userId, title: title.slice(0, 200), description }).returning({ id: schema.albums.id })
    albumId = a!.id
  }
  await db.insert(schema.albumAssets).values({ albumId, assetId }).onConflictDoNothing()
}

/** Apply what the sidecar knew. EXIF wins for place and date, so only empty fields are filled in. */
async function applyMeta(assetId: string, meta: SidecarMeta | undefined, archived: boolean) {
  if (!meta && !archived) return
  const [a] = await db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).limit(1)
  if (!a) return
  const patch: Record<string, unknown> = {}
  if (meta?.latitude !== undefined && a.latitude == null) { patch.latitude = meta.latitude; patch.longitude = meta.longitude }
  if (meta?.description && !a.description) patch.description = meta.description
  if (meta?.favorite && !a.isFavorite) patch.isFavorite = true
  if ((archived || meta?.archived) && !a.isArchived) patch.isArchived = true
  if (!Object.keys(patch).length) return
  await db.update(schema.assets).set({ ...patch, updatedAt: new Date() }).where(eq(schema.assets.id, assetId))
}

type RunState = {
  session: ImportSession
  user: User
  loc: StorageLocation
  index: ImportIndex
  issues: ImportIssue[]
  counts: { total: number; imported: number; duplicates: number; skipped: number; failed: number; bytesDone: number }
  lastSave: number
}

function note(st: RunState, file: string, reason: string) {
  if (st.issues.length < ISSUE_CAP) st.issues.push({ file: file.slice(0, 400), reason })
  else st.session.issuesTruncated++
}

/** Write progress at most four times a second: the SSE stream is driven by these. */
async function beat(st: RunState, phase: string, file: string | null, force = false) {
  const now = Date.now()
  if (!force && now - st.lastSave < 250) return
  st.lastSave = now
  await save(st.session.id, {
    phase, currentFile: file, ...st.counts, issues: st.issues, issuesTruncated: st.session.issuesTruncated,
  } as Patch)
}

/** Stream one entry out of the archive into the library. */
async function importEntry(st: RunState, e: ArchiveEntry, source: ImportSession['source']) {
  const dir = dirOf(e.path)
  if (st.index.skippedDirs.some((d) => dir === d || dir.startsWith(`${d}/`))) { st.counts.skipped++; return }
  if (source === 'google') {
    const orig = editedOriginal(e.name)
    if (orig) { st.counts.skipped++; note(st, e.path, `edited copy of ${orig} (the original was imported instead)`); return }
  }
  const meta = lookupMeta(st.index, e.name)
  if (meta?.trashed) { st.counts.skipped++; return }

  const path = await newStagingPath(st.loc)
  const w = await new EncryptWriter(path, { sha1: true, headBytes: SNIFF_BYTES }).open()
  let size = 0
  try {
    for await (const chunk of await e.open()) await w.write(chunk)
    const r = await w.close()
    size = r.size
    const out = await ingestStaged(null, st.user, { loc: st.loc, path, size, sha1: r.sha1!, head: w.head }, {
      filename: e.name, tzOffset: 0, modifiedMs: meta?.takenAtMs ?? e.mtimeMs ?? null,
    })
    const archived = st.index.archivedDirs.some((d) => dir === d || dir.startsWith(`${d}/`))
    await applyMeta(out.body.id, meta, archived)
    // The motion half of a Live Photo is shown through its still, so it never becomes an album item itself.
    const [row] = await db.select({ motion: schema.assets.isLiveMotion }).from(schema.assets).where(eq(schema.assets.id, out.body.id)).limit(1)
    if (!row?.motion) for (const title of st.index.albums[lower(e.name)] ?? []) await addToAlbum(st.user.id, title, st.index.albumInfo[title] ?? null, out.body.id)
    if (out.body.duplicate) st.counts.duplicates++; else st.counts.imported++
  } catch (err: any) {
    await w.abort().catch(() => {})
    await rm(path, { force: true }).catch(() => {})
    st.counts.failed++
    note(st, e.path, String(err?.message ?? err).slice(0, 300))
  } finally {
    st.counts.bytesDone += Math.max(size, 0) || e.size
  }
}

/** Run one import session to completion (or until it is cancelled). */
export async function runImport(importId: string): Promise<void> {
  const [session] = await db.select().from(schema.importSessions).where(eq(schema.importSessions.id, importId)).limit(1)
  if (!session) return
  if (['done', 'cancelled'].includes(session.status)) return
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, session.userId)).limit(1)
  if (!user) return
  cancelled.delete(importId)
  const list = archives(session)
  const loc = await getDefaultLocation()
  const st: RunState = {
    session, user, loc, index: emptyIndex(), issues: ((session.issues as ImportIssue[] | null) ?? []).slice(0, ISSUE_CAP),
    counts: {
      total: session.total, imported: session.imported, duplicates: session.duplicates,
      skipped: session.skipped, failed: session.failed, bytesDone: Number(session.bytesDone),
    },
    lastSave: 0,
  }

  try {
    const resume = session.cursor as ImportCursor | null
    // Indexing is only redone when the previous run did not get to the end of it.
    if (!session.index || session.status === 'uploading' || session.status === 'ready') {
      await save(importId, {
        status: 'indexing', phase: 'Reading metadata', startedAt: session.startedAt ?? new Date(), error: null,
        bytesTotal: list.reduce((n, a) => n + a.size, 0),
      })
      st.index = await buildIndex(session, (file) => beat(st, 'Reading metadata', file))
      if (st.index.metaCapped) note(st, '(whole import)', `More than ${MAX_INDEX.toLocaleString('en')} photo details files: the rest are imported without their dates, places and descriptions from Google. Import very large libraries in several smaller batches.`)
      if (!(await stillRunning(importId))) return void (await finish(importId, 'cancelled', st))
      await save(importId, { index: st.index, cursor: { archive: 0, after: null } })
    } else {
      st.index = session.index as ImportIndex
    }

    await save(importId, { status: 'importing', phase: 'Importing photos' })
    for (let i = resume?.archive ?? 0; i < list.length; i++) {
      const a = list[i]!
      if (a.done) continue
      let after = i === resume?.archive ? resume?.after ?? null : null
      let n = 0
      await walkArchive(a, a.kind, a.name, async (e) => {
        if (after) { if (e.path === after) after = null; return }
        if (!detectMedia(e.name)) return
        if (++n % 20 === 0 && !(await stillRunning(importId))) return false
        st.counts.total++
        await beat(st, 'Importing photos', e.name)
        await importEntry(st, e, session.source)
        await save(importId, { cursor: { archive: i, after: e.path }, ...st.counts, issues: st.issues } as Patch)
        return
      })
      if (!(await stillRunning(importId))) return void (await finish(importId, 'cancelled', st))
      a.done = true
      // An uploaded part has been read: its disk space is wanted back before the next part is processed.
      // Files in the server import folder belong to the admin and are left alone.
      if (!a.plain) await rm(a.path, { force: true }).catch(() => {})
      await save(importId, { archives: list, cursor: { archive: i + 1, after: null } })
    }
    await finish(importId, 'done', st)
  } catch (e: any) {
    if (isCancelled(importId)) return void (await finish(importId, 'cancelled', st))
    await finish(importId, 'failed', st, String(e?.message ?? e).slice(0, 2000))
    throw e
  }
}

async function finish(id: string, status: ImportSession['status'], st: RunState, error?: string) {
  await save(id, {
    status, phase: status === 'done' ? 'Finished' : status === 'cancelled' ? 'Cancelled' : 'Failed', currentFile: null,
    finishedAt: new Date(), error: error ?? null, ...st.counts, issues: st.issues, issuesTruncated: st.session.issuesTruncated,
  } as Patch)
  cancelled.delete(id)
}

/** Free the staged archives of a session that is being deleted. */
export async function dropStagedArchives(s: ImportSession) {
  for (const a of archives(s)) if (!a.plain) await rm(a.path, { force: true }).catch(() => {})
}

export const importKindOf = archiveKind
export const countOpenImports = async (userId: string) => {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.importSessions)
    .where(and(eq(schema.importSessions.userId, userId), sql`status in ('uploading','ready','indexing','importing')`))
  return r!.n
}
