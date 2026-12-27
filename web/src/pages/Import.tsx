/**
 * Bringing an old library in from Google Photos or iCloud.
 *
 * Neither service lets an app pull a library directly any more, so both start the same way: the person asks
 * their provider for a copy of their data, downloads the parts, and drops them here. /import picks a source
 * and takes the parts; /import/:id is the progress screen, fed by Server-Sent Events and falling back to
 * polling where EventSource is unavailable.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle, Apple, ArrowRight, CheckCircle2, Clock, FileArchive, FolderUp, Images, Plus, XCircle,
} from 'lucide-react'
import { api, ok, type S } from '../api/client'
import { bytes, duration, pct } from '../lib/format'
import { errMsg, useToast } from '../lib/toast'
import { importPct, invalidateAfterImport, isArchive, sendArchive, type ImportSource, type PartState } from '../lib/importer'
import { PageHeader } from '../components/Layout'
import { Badge, Button, Empty, PageSpinner, Progress, Section, Spinner, confirm, cx } from '../components/ui'

type ImportStatus = S['ImportStatus']

const SOURCES: { id: ImportSource; title: string; sub: string; icon: typeof Images; steps: string[]; note?: string }[] = [
  {
    id: 'google',
    title: 'Google Photos',
    sub: 'Takeout .zip parts',
    icon: Images,
    steps: [
      'Open takeout.google.com and sign in.',
      'Press "Deselect all", then tick Google Photos only.',
      'Choose "Export once", file type .zip and a part size of 50 GB.',
      'Google emails a download link, usually within a few hours.',
      'Download every part and drop them all here together.',
    ],
    note: 'Dates, places, captions, favourites and album membership live in the .json files beside each photo, so add every part: a photo in one part often has its metadata in another.',
  },
  {
    id: 'apple',
    title: 'iCloud Photos',
    sub: 'Apple copy of your data',
    icon: Apple,
    steps: [
      'Open privacy.apple.com and sign in.',
      'Choose "Request a copy of your data".',
      'Tick iCloud Photos and pick the largest file size offered.',
      'Apple takes up to a week and then emails a download link.',
      'Download every part and drop them all here together.',
    ],
    note: 'Apple ships dates and favourites in "Photo Details.csv" and one CSV per album. Keep those files in the archive and they are read automatically.',
  },
  {
    id: 'generic',
    title: 'A folder or zip',
    sub: 'Any old backup',
    icon: FolderUp,
    steps: [
      'Zip up the folder you want to bring in (or use the .zip you already have).',
      'Drop it here. Sub-folders are kept as they are.',
      'Dates come from each file\'s own EXIF data.',
    ],
  },
]

export function ImportPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const qc = useQueryClient()
  const [source, setSource] = useState<ImportSource | null>(null)
  const [params, setParams] = useSearchParams()
  const list = useQuery({ queryKey: ['imports'], queryFn: () => ok(api.GET('/api/imports')) })
  const running = (list.data ?? []).filter((i) => !i.finished)
  const past = (list.data ?? []).filter((i) => i.finished)

  const begin = async (id: ImportSource) => {
    setSource(id)
    try {
      const s = await ok(api.POST('/api/imports', { body: { source: id } }))
      qc.invalidateQueries({ queryKey: ['imports'] })
      navigate(`/import/${s.id}`)
    } catch (e) {
      setSource(null)
      toast(errMsg(e), 'error')
    }
  }

  // The Upload menu links straight to one source, so ?source= skips the card and opens a session at once.
  // Mount only: the parameter is cleared immediately, and a second run would create a second session.
  useEffect(() => {
    const want = params.get('source')
    if (!want) return
    setParams({}, { replace: true })
    if (SOURCES.some((s) => s.id === want)) void begin(want as ImportSource)
     
  }, [])

  return (
    <div className="pb-16">
      <PageHeader title="Import a library" sub="Move everything out of Google Photos or iCloud and into PhotoX. Nothing leaves this server." />
      <div className="mx-auto max-w-4xl space-y-5 px-4 sm:px-6">
        {running.length > 0 && (
          <Section title="In progress">
            <div className="space-y-2">{running.map((i) => <ImportRow key={i.id} s={i} />)}</div>
          </Section>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          {SOURCES.map((s) => (
            <button key={s.id} onClick={() => begin(s.id)} disabled={source !== null}
              className="group flex flex-col items-start gap-2 rounded-2xl border border-zinc-200 bg-white p-5 text-left transition hover:border-brand-400 hover:shadow-lg disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-900">
              <s.icon className="size-7 text-brand-500" />
              <div className="font-semibold">{s.title}</div>
              <div className="text-xs text-zinc-500">{s.sub}</div>
              <span className="mt-2 flex items-center gap-1 text-sm font-medium text-brand-600 dark:text-brand-400">
                {source === s.id ? <Spinner className="size-4" /> : <>Start<ArrowRight className="size-4 transition group-hover:translate-x-0.5" /></>}
              </span>
            </button>
          ))}
        </div>
        <Section title="How it works" description="The same three steps whichever service you are leaving.">
          <ol className="space-y-3 text-sm text-zinc-600 dark:text-zinc-300">
            <li className="flex gap-3"><Badge>1</Badge><span>Ask Google or Apple for a copy of your photos. They prepare it and email you a link.</span></li>
            <li className="flex gap-3"><Badge>2</Badge><span>Download the parts, then drop all of them here at once. Big parts upload in pieces and continue where they stopped if the connection drops.</span></li>
            <li className="flex gap-3"><Badge>3</Badge><span>PhotoX reads the metadata, then imports every photo and video: dates, places, captions, favourites and albums come across, duplicates are skipped.</span></li>
          </ol>
        </Section>
        {past.length > 0 && (
          <Section title="Finished imports">
            <div className="space-y-2">{past.map((i) => <ImportRow key={i.id} s={i} />)}</div>
          </Section>
        )}
      </div>
    </div>
  )
}

const sourceName = (s: string) => SOURCES.find((x) => x.id === s)?.title ?? s

function StatusBadge({ s }: { s: ImportStatus }) {
  if (s.status === 'done') return <Badge tone="green">Finished</Badge>
  if (s.status === 'failed') return <Badge tone="red">Failed</Badge>
  if (s.status === 'cancelled') return <Badge tone="amber">Cancelled</Badge>
  if (s.status === 'uploading' || s.status === 'ready') return <Badge tone="blue">Waiting for files</Badge>
  return <Badge tone="blue">{s.phase ?? 'Running'}</Badge>
}

function ImportRow({ s }: { s: ImportStatus }) {
  return (
    <Link to={`/import/${s.id}`} className="flex items-center gap-3 rounded-xl border border-zinc-200 px-4 py-3 text-sm transition hover:border-brand-400 dark:border-zinc-800">
      <FileArchive className="size-5 shrink-0 text-zinc-400" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{sourceName(s.source)}</div>
        <div className="truncate text-xs text-zinc-500">{s.imported.toLocaleString()} imported · {s.archives.length} {s.archives.length === 1 ? 'file' : 'files'}</div>
      </div>
      <StatusBadge s={s} />
    </Link>
  )
}

/** Live status: SSE while the browser supports it, polling otherwise or once the stream drops. */
function useImportStatus(id: string, initial?: ImportStatus) {
  const qc = useQueryClient()
  const [live, setLive] = useState<ImportStatus | null>(initial ?? null)
  const [streaming, setStreaming] = useState(false)
  const poll = useQuery({
    queryKey: ['import', id],
    queryFn: () => ok(api.GET('/api/imports/{id}', { params: { path: { id } } })),
    refetchInterval: streaming ? false : 2000,
  })
  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    const es = new EventSource(`/api/imports/${id}/events`, { withCredentials: true })
    es.addEventListener('open', () => setStreaming(true))
    es.addEventListener('status', (e) => {
      const s = JSON.parse((e as MessageEvent).data) as ImportStatus
      setLive(s)
      // The header pill reads this cache entry, so writing it here is what keeps the two from disagreeing.
      qc.setQueryData(['import', id], s)
      if (s.finished) {
        es.close(); setStreaming(false)
        qc.invalidateQueries({ queryKey: ['imports'] })
        invalidateAfterImport(qc)
      }
    })
    es.addEventListener('error', () => setStreaming(false))
    return () => { es.close(); setStreaming(false) }
  }, [id, qc])
  // Whichever source last said something: the stream is quicker, the poll is the safety net.
  const s = live && poll.data ? (live.finished || !poll.data.finished ? live : poll.data) : live ?? poll.data ?? null
  return { status: s ?? null, pending: poll.isPending && !live, error: poll.error }
}

export function ImportRunPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const qc = useQueryClient()
  const { status, pending, error } = useImportStatus(id)
  const [parts, setParts] = useState<PartState[]>([])
  const [sending, setSending] = useState(false)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [dropping, setDropping] = useState(false)
  const [guideOpen, setGuideOpen] = useState(true)
  const seq = useRef(0)
  // A phone has no drag and drop and little room: the steps fold away once there are parts to watch, and the
  // dashed box says what tapping it does instead of asking for a drop that cannot happen.
  const touch = useMemo(() => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches, [])
  // The bar needs a rate, and the server only reports totals, so speed is measured here.
  const marks = useRef<{ t: number; done: number }[]>([])

  const add = useCallback(async (files: File[]) => {
    const picked = files.filter(isArchive)
    if (!picked.length) { if (files.length) toast('Only .zip, .tar and .tar.gz archives can be imported', 'error'); return }
    const queued = picked.map((f) => ({ key: ++seq.current, name: f.name, size: f.size, loaded: 0, state: 'queued' as const }))
    setParts((l) => [...l, ...queued])
    setGuideOpen(false)
    setSending(true)
    for (let i = 0; i < picked.length; i++) {
      const key = queued[i]!.key
      const patch = (p: Partial<PartState>) => setParts((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)))
      patch({ state: 'sending' })
      try {
        await sendArchive(id, picked[i]!, (loaded) => patch({ loaded }))
        patch({ state: 'done', loaded: picked[i]!.size })
      } catch (e) {
        patch({ state: 'error', error: errMsg(e) })
      }
    }
    setSending(false)
    qc.invalidateQueries({ queryKey: ['import', id] })
  }, [id, qc, toast])

  const start = async () => {
    setBusy(true)
    try {
      await ok(api.POST('/api/imports/{id}/start', { params: { path: { id } } }))
      setParts([])
      qc.invalidateQueries({ queryKey: ['import', id] })
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  const cancel = async () => {
    if (!(await confirm({ title: 'Stop this import?', body: 'Photos already imported stay in your library. The rest of the archives are discarded.', confirm: 'Stop import', danger: true }))) return
    setBusy(true)
    try { await ok(api.POST('/api/imports/{id}/cancel', { params: { path: { id } } })); qc.invalidateQueries({ queryKey: ['import', id] }) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  const remove = async () => {
    if (!(await confirm({ title: 'Delete this import?', body: 'Only the record and any archives still on the server go; imported photos stay.', confirm: 'Delete', danger: true }))) return
    try { await ok(api.DELETE('/api/imports/{id}', { params: { path: { id } } })); qc.invalidateQueries({ queryKey: ['imports'] }); navigate('/import') } catch (e) { toast(errMsg(e), 'error') }
  }

  const rate = useMemo(() => {
    if (!status || status.finished || !status.bytesDone) return null
    const now = Date.now()
    const m = marks.current
    if (!m.length || m[m.length - 1]!.done !== status.bytesDone) m.push({ t: now, done: status.bytesDone })
    while (m.length > 12) m.shift()
    if (m.length < 2) return null
    const first = m[0]!, last = m[m.length - 1]!
    const secs = (last.t - first.t) / 1000
    return secs > 0.5 ? (last.done - first.done) / secs : null
  }, [status])

  if (pending) return <PageSpinner />
  if (error || !status) return <Empty icon={<AlertTriangle className="size-10" />} title="Import not found"><Link className="text-brand-600 dark:text-brand-400" to="/import">Back to imports</Link></Empty>

  const guide = SOURCES.find((s) => s.id === status.source)
  const collecting = status.status === 'uploading' || status.status === 'ready'
  const live = !collecting && !status.finished
  const overall = importPct(status)
  const eta = rate && rate > 0 ? duration(((status.bytesTotal - status.bytesDone) / rate) * 1000) : null
  const uploaded = parts.filter((p) => p.state === 'done').length

  return (
    <div className="pb-16">
      <PageHeader title={`Import from ${sourceName(status.source)}`} sub={<Link to="/import" className="hover:underline">All imports</Link>}>
        <StatusBadge s={status} />
      </PageHeader>
      <div className="mx-auto max-w-3xl space-y-5 px-4 sm:px-6">
        {collecting && (
          <>
            {guide && (
              <Section title={`Getting your photos out of ${guide.title}`} description={guideOpen ? 'Do this once; the download link arrives by email.' : undefined}
                actions={<Button variant="ghost" onClick={() => setGuideOpen((v) => !v)}>{guideOpen ? 'Hide steps' : 'Show steps'}</Button>}>
                {guideOpen && (
                  <>
                    <ol className="space-y-2 text-sm text-zinc-600 dark:text-zinc-300">
                      {guide.steps.map((t, i) => <li key={i} className="flex gap-3"><Badge>{i + 1}</Badge><span>{t}</span></li>)}
                    </ol>
                    {guide.note && <p className="mt-4 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{guide.note}</p>}
                  </>
                )}
              </Section>
            )}
            <Section title="Add the archives" description={`${status.archives.length} ${status.archives.length === 1 ? 'file' : 'files'} ready · ${bytes(status.bytesTotal)}`}
              actions={<Button onClick={() => fileRef.current?.click()} disabled={sending}><Plus className="size-4" />Choose files</Button>}>
              <button type="button" onClick={() => fileRef.current?.click()} disabled={sending}
                onDragOver={(e) => { e.preventDefault(); setDropping(true) }}
                onDragLeave={() => setDropping(false)}
                onDrop={(e) => { e.preventDefault(); setDropping(false); add([...e.dataTransfer.files]) }}
                className={cx('w-full rounded-2xl border-2 border-dashed p-8 text-center transition', dropping ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/10' : 'border-zinc-300 hover:border-brand-400 dark:border-zinc-700')}>
                <FileArchive className="mx-auto size-8 text-zinc-400" />
                <div className="mt-2 text-sm font-medium">{touch ? 'Tap to choose files' : 'Drop every part here'}</div>
                <div className="text-xs text-zinc-500">.zip, .tar or .tar.gz · uploads continue where they stop</div>
              </button>
              <input ref={fileRef} type="file" multiple accept=".zip,.tar,.tgz,.gz" hidden
                onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = '' }} />
              {parts.length > 0 && (
                <ul className="mt-4 space-y-2 text-sm">
                  {parts.map((p) => (
                    <li key={p.key}>
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate" title={p.error ?? p.name}>{p.name}</span>
                        {p.state === 'done' && <CheckCircle2 className="size-4 text-emerald-500" />}
                        {p.state === 'error' && <XCircle className="size-4 text-red-500" />}
                        {p.state === 'queued' && <span className="text-xs text-zinc-400">waiting</span>}
                        {p.state === 'sending' && <span className="text-xs text-zinc-500">{Math.round(pct(p.loaded, p.size))}%</span>}
                      </div>
                      {p.state === 'sending' && <Progress value={pct(p.loaded, p.size)} className="mt-1 h-1" />}
                      {p.state === 'error' && <div className="mt-0.5 text-xs text-red-500">{p.error}</div>}
                    </li>
                  ))}
                </ul>
              )}
              {status.archives.length > 0 && (
                <ul className="mt-4 space-y-1 text-xs text-zinc-500">
                  {status.archives.map((a) => <li key={a.name} className="flex gap-2"><CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" /><span className="truncate">{a.name}</span><span>{bytes(a.size)}</span></li>)}
                </ul>
              )}
              <div className="mt-5 flex flex-wrap gap-2">
                <Button variant="primary" onClick={start} loading={busy} disabled={!status.archives.length || sending}>
                  Import {status.archives.length ? `${status.archives.length} ${status.archives.length === 1 ? 'file' : 'files'}` : ''}
                </Button>
                <Button variant="ghost" onClick={remove}>Discard</Button>
              </div>
              {sending && <p className="mt-2 text-xs text-zinc-500">{uploaded} of {parts.length} uploaded. Keep this tab open while the files go up.</p>}
            </Section>
            <ServerFolder id={id} />
          </>
        )}

        {!collecting && (
          <Section title={status.finished ? 'Summary' : status.phase ?? 'Working'}
            description={status.finished ? undefined : 'Leave this page if you like: the import keeps running on the server.'}>
            <Progress value={overall} tone={status.status === 'failed' ? 'red' : status.status === 'cancelled' ? 'amber' : 'brand'} className="h-3" />
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-500">
              <span>{bytes(status.bytesDone)} of {bytes(status.bytesTotal)}</span>
              <span>{overall}%</span>
              {rate && <span>{bytes(rate)}/s</span>}
              {eta && <span className="flex items-center gap-1"><Clock className="size-3.5" />{eta} left</span>}
            </div>
            {live && status.currentFile && <div className="mt-2 truncate text-sm text-zinc-600 dark:text-zinc-300" title={status.currentFile}>{status.currentFile}</div>}
            {/* Five tiles over two columns would leave 'Failed' alone on a row, so 'Seen' takes a row of its own. */}
            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Count label="Seen" value={status.total} className="col-span-2 sm:col-span-1" />
              <Count label="Imported" value={status.imported} tone="green" />
              <Count label="Already here" value={status.duplicates} />
              <Count label="Skipped" value={status.skipped} />
              <Count label="Failed" value={status.failed} tone={status.failed ? 'red' : undefined} />
            </div>
            {status.error && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">{status.error}</p>}
            <div className="mt-5 flex flex-wrap gap-2">
              {live && <Button variant="danger" onClick={cancel} loading={busy}>Stop import</Button>}
              {status.finished && status.imported > 0 && <Button variant="primary" onClick={() => navigate('/')}>View imported photos</Button>}
              {status.issues > 0 && <a className="inline-flex" href={`/api/imports/${id}/report.csv`} download><Button variant="secondary">Download report ({status.issues}{status.issuesTruncated ? '+' : ''})</Button></a>}
              {status.finished && <Button variant="ghost" onClick={remove}>Delete this import</Button>}
            </div>
            {status.issues > 0 && <IssueList id={id} />}
          </Section>
        )}
      </div>
    </div>
  )
}

/**
 * Parts the admin already put in this person's folder on the server: nothing to upload, so a huge Takeout
 * can skip the browser entirely. The whole block disappears when folder imports are switched off (403).
 */
function ServerFolder({ id }: { id: string }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const q = useQuery({ queryKey: ['import-folder'], queryFn: () => ok(api.GET('/api/imports/folder')), retry: false })
  if (q.isPending || q.isError || !q.data) return null
  const toggle = (p: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(p)) n.add(p); return n })
  const take = async () => {
    setBusy(true)
    try {
      await ok(api.POST('/api/imports/{id}/folder', { params: { path: { id } }, body: { paths: [...picked] } }))
      setPicked(new Set())
      qc.invalidateQueries({ queryKey: ['import', id] })
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Section title="Already on the server" description={q.data.files.length ? q.data.path : `Put your archives in ${q.data.path} and they appear here.`}>
      {q.data.files.length === 0 ? (
        <p className="text-sm text-zinc-500">Nothing in your folder yet.</p>
      ) : (
        <>
          <ul className="space-y-1 text-sm">
            {q.data.files.map((f) => (
              <li key={f.relPath}>
                <label className="flex cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={picked.has(f.relPath)} onChange={() => toggle(f.relPath)} className="size-4 accent-brand-500" />
                  <span className="min-w-0 flex-1 truncate">{f.relPath}</span>
                  <span className="text-xs text-zinc-500">{bytes(f.size)}</span>
                </label>
              </li>
            ))}
          </ul>
          <Button className="mt-4" onClick={take} loading={busy} disabled={!picked.size}>Add {picked.size || ''} to this import</Button>
        </>
      )}
    </Section>
  )
}

function Count({ label, value, tone, className }: { label: string; value: number; tone?: 'green' | 'red'; className?: string }) {
  return (
    <div className={cx('rounded-xl bg-zinc-100 px-3 py-2 dark:bg-zinc-800/60', className)}>
      <div className={cx('text-lg font-semibold tabular-nums', tone === 'green' && 'text-emerald-600 dark:text-emerald-400', tone === 'red' && 'text-red-600 dark:text-red-400')}>{value.toLocaleString()}</div>
      <div className="text-xs text-zinc-500">{label}</div>
    </div>
  )
}

function IssueList({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['import-issues', id], queryFn: () => ok(api.GET('/api/imports/{id}/issues', { params: { path: { id } } })) })
  if (!q.data?.issues.length) return null
  return (
    <details className="mt-5 text-sm">
      <summary className="cursor-pointer text-zinc-600 dark:text-zinc-300">What was not imported</summary>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto text-xs text-zinc-500">
        {q.data.issues.map((i, n) => <li key={n}><span className="font-medium text-zinc-700 dark:text-zinc-300">{i.file}</span> — {i.reason}</li>)}
      </ul>
      {q.data.truncated > 0 && <p className="mt-2 text-xs text-zinc-500">and {q.data.truncated.toLocaleString()} more.</p>}
    </details>
  )
}
