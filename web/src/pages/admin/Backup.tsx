import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Cloud, Eye, EyeOff, HardDrive, Play, Plus, RefreshCw, Server, Trash2, XCircle } from 'lucide-react'
import { api, ok, type Settings } from '../../api/client'
import { ago, bytes, dateTime, duration, num } from '../../lib/format'
import { errMsg, useToast } from '../../lib/toast'
import { Badge, Button, Field, Input, Modal, PageSpinner, Section, Spinner, Switch, cx } from '../../components/ui'
import { useSettings } from './common'

type Backup = Settings['backup']
type Kind = 'local' | 'b2' | 's3' | 'sftp' | 'rest' | 'custom'

const kinds: { id: Kind; label: string; icon: typeof HardDrive; example: string; env: string[]; help: string }[] = [
  { id: 'local', label: 'External drive', icon: HardDrive, example: '/mnt/backup/photox', env: [], help: 'A USB drive or second disk mounted on the server. Use a drive that is not part of the RAID array.' },
  { id: 'b2', label: 'Backblaze B2', icon: Cloud, example: 'b2:my-bucket:photox', env: ['B2_ACCOUNT_ID', 'B2_ACCOUNT_KEY'], help: 'Create a private bucket and an application key limited to that bucket. Roughly $6/TB/month.' },
  { id: 's3', label: 'S3-compatible', icon: Cloud, example: 's3:https://s3.us-west-2.amazonaws.com/my-bucket/photox', env: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'], help: 'Amazon S3, Wasabi, Cloudflare R2, MinIO and others. Use the full endpoint URL.' },
  { id: 'sftp', label: 'SFTP', icon: Server, example: 'sftp:user@nas.local:/backups/photox', env: [], help: 'Another machine reachable over SSH (a NAS or a relative\'s PC). The server needs key-based SSH access.' },
  { id: 'rest', label: 'REST server', icon: Server, example: 'rest:https://user:pass@backup.example.com/photox', env: [], help: 'A restic rest-server instance, ideally started with --append-only so the server cannot delete old snapshots.' },
  { id: 'custom', label: 'Other', icon: Server, example: '', env: [], help: 'Any repository string restic understands (Azure, GCS, rclone...). Add the credentials it needs as environment variables.' },
]
const kindOf = (repo: string): Kind =>
  !repo ? 'local' : repo.startsWith('b2:') ? 'b2' : repo.startsWith('s3:') ? 's3' : repo.startsWith('sftp:') ? 'sftp' : repo.startsWith('rest:') ? 'rest' : repo.startsWith('/') ? 'local' : 'custom'

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function AdminBackup() {
  const qc = useQueryClient()
  const toast = useToast()
  const { settings, save } = useSettings()
  const status = useQuery({ queryKey: ['admin', 'backup'], queryFn: () => ok(api.GET('/api/admin/backup')), refetchInterval: (q) => (q.state.data?.running ? 3000 : 30_000) })
  const runs = useQuery({ queryKey: ['admin', 'backup', 'runs'], queryFn: () => ok(api.GET('/api/admin/backup/runs')), refetchInterval: status.data?.running ? 3000 : false })
  const [draft, setDraft] = useState<Backup>()
  const [kind, setKind] = useState<Kind>('local')
  const [busy, setBusy] = useState<'save' | 'run' | 'check' | 'init' | null>(null)
  const [check, setCheck] = useState<{ ok: boolean; initialized: boolean; message: string } | null>(null)
  const [logId, setLogId] = useState<string | null>(null)
  const [showSnaps, setShowSnaps] = useState(false)

  useEffect(() => { if (settings && !draft) { setDraft(structuredClone(settings.backup)); setKind(kindOf(settings.backup.repository)) } }, [settings, draft])
  const dirty = useMemo(() => !!draft && !!settings && JSON.stringify(draft) !== JSON.stringify(settings.backup), [draft, settings])

  if (!draft || status.isPending) return <PageSpinner />
  const st = status.data
  const set = (p: Partial<Backup>) => setDraft({ ...draft, ...p })
  const k = kinds.find((x) => x.id === kind)!

  const pickKind = (id: Kind) => {
    setKind(id)
    const env = { ...draft.env }
    for (const name of kinds.find((x) => x.id === id)!.env) if (!(name in env)) env[name] = ''
    set({ env })
  }

  const doSave = async () => {
    setBusy('save')
    // Drop blank variables so they don't override restic defaults.
    const env = Object.fromEntries(Object.entries(draft.env).filter(([n]) => n.trim()).map(([n, v]) => [n.trim(), v]))
    if (await save({ backup: { ...draft, env } }, 'Backup settings saved')) {
      const fresh = qc.getQueryData<Settings>(['admin', 'settings'])
      if (fresh) setDraft(structuredClone(fresh.backup))
    }
    setBusy(null)
  }
  const doCheck = async (init: boolean) => {
    setBusy(init ? 'init' : 'check'); setCheck(null)
    try { setCheck(await ok(api.POST('/api/admin/backup/check', { body: { init } }))) } catch (e) { setCheck({ ok: false, initialized: false, message: errMsg(e) }) }
    setBusy(null)
  }
  const runNow = async () => {
    setBusy('run')
    try {
      await ok(api.POST('/api/admin/backup/run'))
      toast('Backup started')
      qc.invalidateQueries({ queryKey: ['admin', 'backup'] })
    } catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }

  return (
    <>
      <div className="flex items-start gap-3 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200">
        <AlertTriangle className="mt-0.5 size-5 shrink-0" />
        <div>
          <b>RAID1 is not a backup.</b> It survives a dead drive, but accidental deletion, ransomware or a corrupted filesystem hit both copies at once.
          PhotoX uses <a className="underline" href="https://restic.net" target="_blank" rel="noreferrer">restic</a> to keep encrypted, deduplicated, versioned snapshots somewhere else.
          Best practice is 3-2-1: three copies, on two kinds of media, one of them off-site.
        </div>
      </div>

      <Section title="Status" actions={<>
        <Button variant="secondary" size="sm" onClick={() => setShowSnaps(true)} disabled={!st?.configured}>Snapshots</Button>
        <Button variant="primary" size="sm" onClick={runNow} loading={busy === 'run'} disabled={!st?.configured || st?.running || dirty || !st?.resticVersion}><Play className="size-4" />Back up now</Button>
      </>}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatusItem label="restic" ok={!!st?.resticVersion} value={st?.resticVersion ?? 'Not installed'} sub={st?.resticVersion ? undefined : 'Install with: sudo apt install restic'} />
          <StatusItem label="Schedule" ok={!!st?.enabled && !!st?.configured} value={!st?.configured ? 'Not configured' : st.enabled ? 'Enabled' : 'Paused'} sub={st?.nextRunAt ? `Next run ${dateTime(st.nextRunAt)}` : undefined} />
          <StatusItem label="Last backup" ok={st?.lastRun ? st.lastRun.status === 'success' : null} value={st?.running ? 'Running now…' : st?.lastRun ? `${st.lastRun.status === 'success' ? 'Succeeded' : st.lastRun.status === 'failed' ? 'Failed' : st.lastRun.status} ${ago(st.lastRun.startedAt)}` : 'Never'} sub={st?.lastRun ? dateTime(st.lastRun.startedAt) : undefined} />
          <StatusItem label="Last snapshot size" ok={null} value={sizeOf(st?.lastRun?.summary as Summary)} sub={filesOf(st?.lastRun?.summary as Summary)} />
        </div>
        {dirty && <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">Save your changes before running a backup.</p>}
      </Section>

      <Section title="Destination" description="Where snapshots are stored. They are encrypted with the repository password before they leave this server.">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {kinds.map((x) => (
            <button key={x.id} type="button" onClick={() => pickKind(x.id)}
              className={cx('flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition',
                kind === x.id ? 'border-brand-500 bg-brand-50 text-brand-800 dark:bg-brand-500/10 dark:text-brand-300' : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700')}>
              <x.icon className="size-5" />{x.label}
            </button>
          ))}
        </div>
        <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">{k.help}</p>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Field label="Repository" hint={k.example ? <>Example: <code>{k.example}</code></> : 'See restic docs for the repository format.'}>
            <Input value={draft.repository} onChange={(e) => set({ repository: e.target.value })} placeholder={k.example} spellCheck={false} />
          </Field>
          <Field label="Repository password" hint="Store this somewhere safe outside PhotoX (a password manager or on paper). Without it the backup cannot be restored.">
            <Secret value={draft.password} onChange={(password) => set({ password })} />
          </Field>
        </div>
        <EnvEditor env={draft.env} onChange={(env) => set({ env })} />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => doCheck(false)} loading={busy === 'check'} disabled={dirty || !draft.repository}><RefreshCw className="size-4" />Test connection</Button>
          <Button size="sm" onClick={() => doCheck(true)} loading={busy === 'init'} disabled={dirty || !draft.repository}>Initialize repository</Button>
          {dirty && <span className="text-xs text-zinc-500">Save first to test the new values.</span>}
        </div>
        {check && (
          <div className={cx('mt-3 flex items-start gap-2 rounded-xl p-3 text-sm', check.ok ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200' : 'bg-red-50 text-red-800 dark:bg-red-500/10 dark:text-red-200')}>
            {check.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <XCircle className="mt-0.5 size-4 shrink-0" />}
            <div className="min-w-0 whitespace-pre-wrap break-words">{check.message}{check.ok && !check.initialized && ' Click "Initialize repository" to create it.'}</div>
          </div>
        )}
      </Section>

      <Section title="Schedule & retention" description="Old snapshots are pruned after each run. Because restic deduplicates, keeping many snapshots costs little extra space.">
        <Switch label="Automatic backups" description="Run on the schedule below. You can still start a backup manually at any time." checked={draft.enabled} onChange={(enabled) => set({ enabled })} />
        <div className="mt-2 grid gap-4 sm:grid-cols-3">
          <Field label="Frequency">
            <select className="input" value={draft.schedule.frequency} onChange={(e) => set({ schedule: { ...draft.schedule, frequency: e.target.value as 'daily' | 'weekly' } })}>
              <option value="daily">Every night</option><option value="weekly">Once a week</option>
            </select>
          </Field>
          {draft.schedule.frequency === 'weekly' && (
            <Field label="Day">
              <select className="input" value={draft.schedule.weekday} onChange={(e) => set({ schedule: { ...draft.schedule, weekday: Number(e.target.value) } })}>
                {weekdays.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            </Field>
          )}
          <Field label="Time" hint="Server local time">
            <Input type="time" value={draft.schedule.time} onChange={(e) => set({ schedule: { ...draft.schedule, time: e.target.value } })} />
          </Field>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {([['keepDaily', 'Daily snapshots'], ['keepWeekly', 'Weekly'], ['keepMonthly', 'Monthly'], ['keepYearly', 'Yearly']] as const).map(([key, label]) => (
            <Field key={key} label={`Keep ${label.toLowerCase()}`}>
              <Input type="number" min={0} value={draft.retention[key]} onChange={(e) => set({ retention: { ...draft.retention, [key]: Math.max(0, Number(e.target.value) || 0) } })} />
            </Field>
          ))}
        </div>
        <div className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800">
          <Switch label="Include database" description="Albums, users, favorites, descriptions and settings (a consistent pg_dump taken just before the snapshot). Strongly recommended." checked={draft.includeDatabase} onChange={(includeDatabase) => set({ includeDatabase })} />
          <Switch label="Include thumbnails" description="Thumbnails can be regenerated from originals, so leaving them out makes backups smaller and faster." checked={draft.includeThumbnails} onChange={(includeThumbnails) => set({ includeThumbnails })} />
        </div>
      </Section>

      {dirty && (
        <div className="sticky bottom-4 z-10 flex justify-end gap-2">
        <Button variant="ghost" className="bg-white dark:bg-zinc-900" onClick={() => { setDraft(structuredClone(settings!.backup)); setKind(kindOf(settings!.backup.repository)) }}>Discard</Button>
        <Button variant="primary" onClick={doSave} loading={busy === 'save'} className="shadow-lg">Save backup settings</Button>
      </div>
      )}

      <Section title="History" actions={<Button size="sm" variant="ghost" onClick={() => runs.refetch()}><RefreshCw className="size-4" /></Button>}>
        {runs.isPending ? <Spinner /> : !runs.data?.length ? <p className="text-sm text-zinc-500">No backups have run yet.</p> : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Started</th><th>Trigger</th><th>Status</th><th>Duration</th><th>Added</th><th>Files</th><th /></tr></thead>
              <tbody>
                {runs.data.filter((r): r is NonNullable<typeof r> => !!r).map((r) => (
                  <tr key={r.id}>
                    <td title={dateTime(r.startedAt)}>{dateTime(r.startedAt)}</td>
                    <td className="capitalize">{r.trigger}</td>
                    <td><Badge tone={r.status === 'success' ? 'green' : r.status === 'failed' ? 'red' : 'blue'}>{r.status === 'running' && <Spinner className="size-3" />}{r.status}</Badge></td>
                    <td>{r.finishedAt ? duration(Date.parse(r.finishedAt) - Date.parse(r.startedAt)) : '–'}</td>
                    <td>{addedOf(r.summary as Summary)}</td>
                    <td>{filesOf(r.summary as Summary) ?? '–'}</td>
                    <td className="text-right"><Button size="sm" variant="ghost" onClick={() => setLogId(r.id)}>Log</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Restoring" description="Restores are done from the server's command line so a compromised web session can never wipe or overwrite your library.">
        <pre className="overflow-x-auto rounded-xl bg-zinc-950 p-4 text-xs leading-relaxed text-zinc-200">{`# list snapshots
export RESTIC_REPOSITORY='${draft.repository || k.example || '<repository>'}'
export RESTIC_PASSWORD='<repository password>'${Object.keys(draft.env).filter(Boolean).map((n) => `\nexport ${n}='…'`).join('')}
restic snapshots --tag photox

# restore the latest snapshot to a scratch folder, then copy back what you need
restic restore latest --tag photox --target /srv/restore

# the database dump is encrypted: /srv/restore/data/backup/photox-db.dump.pxe
# copy it to <PHOTOX_ROOT>/data/backup/ on the server, then (in the PhotoX folder, asks for the vault passphrase):
sudo docker compose exec photox bun scripts/vault-decrypt.ts /data/backup/photox-db.dump.pxe /tmp/db.dump
sudo docker compose exec photox sh -c 'pg_restore --clean --no-owner -d "$DATABASE_URL" /tmp/db.dump; rm /tmp/db.dump'

# system drive died? sudo bash install.sh --restore  does all of this (README step 17)`}</pre>
      </Section>

      <LogModal id={logId} onClose={() => setLogId(null)} />
      <SnapshotsModal open={showSnaps} onClose={() => setShowSnaps(false)} />
    </>
  )
}

function StatusItem({ label, value, sub, ok: good }: { label: string; value: string; sub?: string | null; ok: boolean | null }) {
  return (
    <div className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/50">
      <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
        {good === true && <CheckCircle2 className="size-3.5 text-emerald-500" />}{good === false && <XCircle className="size-3.5 text-red-500" />}{label}
      </div>
      <div className="mt-1 truncate text-sm font-semibold" title={value}>{value}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400" title={sub}>{sub}</div>}
    </div>
  )
}

type Summary = Record<string, unknown> | null | undefined
const n = (s: Summary, key: string) => (s && typeof s[key] === 'number' ? (s[key] as number) : null)
const sizeOf = (s: Summary) => { const v = n(s, 'total_bytes_processed'); return v == null ? '–' : bytes(v) }
const addedOf = (s: Summary) => { const v = n(s, 'data_added'); return v == null ? '–' : bytes(v) }
const filesOf = (s: Summary) => {
  const total = n(s, 'total_files_processed')
  if (total == null) return null
  const added = n(s, 'files_new') ?? 0, changed = n(s, 'files_changed') ?? 0
  return `${num(total)} files${added || changed ? ` (${num(added)} new, ${num(changed)} changed)` : ''}`
}

function Secret({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false)
  const masked = value === '********'
  return (
    <div className="relative">
      <Input type={show && !masked ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} onFocus={(e) => masked && e.target.select()} autoComplete="new-password" className="pr-10" />
      {!masked && value && (
        <button type="button" onClick={() => setShow(!show)} className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-zinc-400 hover:text-zinc-600" aria-label={show ? 'Hide' : 'Show'}>
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      )}
    </div>
  )
}

function EnvEditor({ env, onChange }: { env: Record<string, string>; onChange: (e: Record<string, string>) => void }) {
  const rows = Object.entries(env)
  const rename = (i: number, name: string) => onChange(Object.fromEntries(rows.map(([k, v], j) => [j === i ? name.toUpperCase().replace(/[^A-Z0-9_]/g, '') : k, v])))
  return (
    <div className="mt-5">
      <div className="label">Credentials (environment variables)</div>
      <p className="hint mb-2">Passed to restic only. Values are encrypted at rest and never shown again after saving.</p>
      <div className="space-y-2">
        {rows.map(([name, value], i) => (
          <div key={i} className="flex gap-2">
            <Input className="w-2/5 font-mono text-xs" value={name} placeholder="NAME" onChange={(e) => rename(i, e.target.value)} spellCheck={false} />
            <div className="flex-1"><Secret value={value} onChange={(v) => onChange({ ...env, [name]: v })} /></div>
            <Button size="icon" variant="ghost" aria-label="Remove" onClick={() => onChange(Object.fromEntries(rows.filter((_, j) => j !== i)))}><Trash2 className="size-4" /></Button>
          </div>
        ))}
      </div>
      <Button size="sm" variant="ghost" className="mt-2" disabled={'' in env} onClick={() => onChange({ ...env, '': '' })}><Plus className="size-4" />Add variable</Button>
    </div>
  )
}

function LogModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['admin', 'backup', 'run', id], queryFn: () => ok(api.GET('/api/admin/backup/runs/{id}', { params: { path: { id: id! } } })), enabled: !!id, refetchInterval: (q) => (q.state.data?.status === 'running' ? 2000 : false) })
  return (
    <Modal open={!!id} onClose={onClose} wide title="Backup log">
      {q.isPending ? <Spinner /> : q.isError ? <p className="text-sm text-red-600">{q.error.message}</p> : (
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded-xl bg-zinc-950 p-3 text-xs text-zinc-200">{q.data.log || 'No output.'}</pre>
      )}
    </Modal>
  )
}

function SnapshotsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ['admin', 'backup', 'snapshots'], queryFn: () => ok(api.GET('/api/admin/backup/snapshots')), enabled: open, retry: false })
  return (
    <Modal open={open} onClose={onClose} wide title="Snapshots in repository">
      {q.isPending ? <Spinner /> : q.isError ? <p className="text-sm text-red-600">{q.error.message}</p> : !q.data.length ? <p className="text-sm text-zinc-500">No snapshots yet.</p> : (
        <table className="table">
          <thead><tr><th>ID</th><th>Time</th><th>Size</th><th>Files</th></tr></thead>
          <tbody>{q.data.map((s) => <tr key={s.id}><td className="font-mono text-xs">{s.id.slice(0, 8)}</td><td>{dateTime(s.time)}</td><td>{s.sizeBytes == null ? '–' : bytes(s.sizeBytes)}</td><td>{num(s.files)}</td></tr>)}</tbody>
        </table>
      )}
    </Modal>
  )
}
