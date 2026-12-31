import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Archive, CheckCircle2, Cpu, Database, HardDrive, Images, Users, XCircle } from 'lucide-react'
import { api, ok } from '../../api/client'
import { ago, bytes, dateTime, num, pct, uptime } from '../../lib/format'
import { Badge, PageSpinner, Progress, Section, Stat } from '../../components/ui'
import { LiveUsage } from './LiveUsage'

export function AdminOverview() {
  const stats = useQuery({ queryKey: ['admin', 'stats'], queryFn: () => ok(api.GET('/api/admin/stats')), refetchInterval: 15_000 })
  const storage = useQuery({ queryKey: ['admin', 'storage'], queryFn: () => ok(api.GET('/api/admin/storage')), refetchInterval: 30_000 })
  const backup = useQuery({ queryKey: ['admin', 'backup'], queryFn: () => ok(api.GET('/api/admin/backup')), refetchInterval: 30_000 })
  if (stats.isPending) return <PageSpinner />
  if (stats.isError) return <div className="text-sm text-red-600">{stats.error.message}</div>
  const s = stats.data
  const raid = storage.data?.raid
  const degraded = raid?.arrays.filter((a: any) => !a.healthy) ?? []
  const def = storage.data?.locations.find((l) => l.isDefault)
  const b = backup.data
  const maxDay = Math.max(1, ...s.uploadsByDay.map((d) => d.count))
  const sys = s.system as typeof s.system & Record<string, unknown>
  return (
    <>
      {degraded.length > 0 && (
        <div className="flex items-start gap-3 rounded-2xl border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
          <AlertTriangle className="mt-0.5 size-5 shrink-0" />
          <div><b>RAID degraded:</b> {degraded.map((a: any) => `${a.name} (${a.state})`).join(', ')}. Replace the failed drive soon; you have no redundancy until it rebuilds. <Link to="/admin/storage" className="underline">Storage details</Link></div>
        </div>
      )}
      {b && (!b.configured || !b.enabled) && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-5 shrink-0" />
          <div><b>No automatic backup.</b> RAID1 protects against a dead drive, not against accidental deletion, ransomware or a corrupted filesystem. <Link to="/admin/backup" className="underline">Set up nightly backups</Link></div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Photos" value={num(s.library.photos)} sub={`${num(s.library.favorites)} favorites · ${num(s.library.albums)} albums`} icon={<Images className="size-4" />} />
        <Stat label="Videos" value={num(s.library.videos)} sub={`${num(s.library.inTrash)} items in trash`} icon={<Images className="size-4" />} />
        <Stat label="Library size" value={bytes(s.library.bytes)} sub={def ? `${bytes((def.disk?.freeBytes ?? 0))} free on ${def.name}` : undefined} icon={<HardDrive className="size-4" />} />
        <Stat label="Users" value={num(s.users.total)} sub={`${s.users.active} active · ${s.users.admins} admin${s.users.admins === 1 ? '' : 's'}`} icon={<Users className="size-4" />} />
      </div>
      <LiveUsage />
      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Drives" actions={<Link to="/admin/storage" className="text-sm text-brand-600 hover:underline dark:text-brand-400">Manage</Link>}>
          <div className="space-y-4">
            {storage.data?.locations.map((l) => (
              <div key={l.id}>
                <div className="mb-1 flex items-center justify-between gap-2 text-sm">
                  <span className="truncate font-medium">{l.name} {l.isDefault && <Badge tone="blue">Default</Badge>} {!l.online && <Badge tone="red">Offline</Badge>}</span>
                  <span className="shrink-0 text-xs text-zinc-500">{bytes((l.disk?.usedBytes ?? 0))} / {bytes((l.disk?.totalBytes ?? 0))}</span>
                </div>
                <Progress value={pct((l.disk?.usedBytes ?? 0), (l.disk?.totalBytes ?? 0))} tone={pct((l.disk?.usedBytes ?? 0), (l.disk?.totalBytes ?? 0)) > 90 ? 'red' : pct((l.disk?.usedBytes ?? 0), (l.disk?.totalBytes ?? 0)) > 75 ? 'amber' : 'brand'} />
                <div className="mt-1 truncate text-xs text-zinc-500">{l.path} · {num(l.assetCount)} files · {bytes(l.bytes)}</div>
              </div>
            ))}
            {raid?.available && raid.arrays.map((a: any) => (
              <div key={a.name} className="flex items-center gap-2 text-sm">
                {a.healthy ? <CheckCircle2 className="size-4 text-emerald-500" /> : <XCircle className="size-4 text-red-500" />}
                <span className="font-medium">{a.name}</span><span className="text-zinc-500">{a.level} · {a.activeDevices}/{a.totalDevices} drives · {a.state}</span>
                {a.operation && <Badge tone="amber">{a.operation.kind} {a.operation.percent}%</Badge>}
              </div>
            ))}
            {raid && !raid.available && <p className="text-xs text-zinc-500">No Linux software RAID detected on this machine.</p>}
          </div>
        </Section>
        <Section title="Backup" actions={<Link to="/admin/backup" className="text-sm text-brand-600 hover:underline dark:text-brand-400">Configure</Link>}>
          {b ? (
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2"><Archive className="size-4 text-zinc-400" />{b.enabled && b.configured ? <Badge tone="green">Scheduled</Badge> : <Badge tone="amber">Not scheduled</Badge>}{b.running && <Badge tone="blue">Running now</Badge>}</div>
              <div>Last backup: {b.lastRun ? <>{dateTime(b.lastRun.startedAt)} <Badge tone={b.lastRun.status === 'success' ? 'green' : b.lastRun.status === 'running' ? 'blue' : 'red'}>{b.lastRun.status}</Badge></> : 'never'}</div>
              <div>Next backup: {b.nextRunAt ? dateTime(b.nextRunAt) : '–'}</div>
              <div className="text-xs text-zinc-500">restic {b.resticVersion ?? 'not installed'}</div>
            </div>
          ) : <PageSpinner />}
        </Section>
        <Section title="Uploads, last 30 days">
          <div className="flex h-32 items-end gap-1">
            {s.uploadsByDay.map((d) => (
              <div key={d.date} title={`${d.date}: ${d.count} items, ${bytes(d.bytes)}`} className="flex-1 rounded-t bg-brand-500/80 hover:bg-brand-500" style={{ height: `${Math.max(2, (d.count / maxDay) * 100)}%` }} />
            ))}
            {s.uploadsByDay.length === 0 && <p className="text-sm text-zinc-500">No uploads yet.</p>}
          </div>
        </Section>
        <Section title="Server" actions={<Link to="/admin/jobs" className="text-sm text-brand-600 hover:underline dark:text-brand-400">Jobs</Link>}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-zinc-500">Host</dt><dd className="truncate">{sys.hostname} · {sys.platform} {sys.release} ({sys.arch})</dd>
            <dt className="text-zinc-500">CPU</dt><dd className="truncate"><Cpu className="mr-1 inline size-3.5" />{sys.cpus} × {sys.cpuModel} · load {sys.loadAvg.map((l) => l.toFixed(2)).join(' ')}</dd>
            <dt className="text-zinc-500">Memory</dt><dd>{bytes(sys.memTotal - sys.memFree)} used of {bytes(sys.memTotal)}</dd>
            <dt className="text-zinc-500">Uptime</dt><dd>machine {uptime(sys.uptimeSec)} · PhotoX {uptime(sys.processUptimeSec)}</dd>
            <dt className="text-zinc-500">Version</dt><dd>PhotoX {sys.version} on {sys.runtime}</dd>
            <dt className="text-zinc-500">Database</dt><dd><Database className="mr-1 inline size-3.5" />{s.database.kind} · {bytes(s.database.sizeBytes)}</dd>
            <dt className="text-zinc-500">Tools</dt><dd className="flex flex-wrap gap-1">{(['ffmpeg', 'restic'] as const).map((t) => <Badge key={t} tone={sys[t] ? 'green' : 'amber'}>{t} {sys[t] ? 'ok' : 'missing'}</Badge>)}</dd>
            <dt className="text-zinc-500">Jobs</dt><dd>{s.jobs.running} running · {s.jobs.queued} queued · {s.jobs.failed > 0 ? <span className="text-red-600">{s.jobs.failed} failed</span> : '0 failed'}</dd>
            <dt className="text-zinc-500">Processing</dt><dd>{s.library.processing} items{s.library.failed ? `, ${s.library.failed} failed` : ''}</dd>
          </dl>
          <p className="mt-3 text-xs text-zinc-500">Updated {ago(new Date(stats.dataUpdatedAt).toISOString())}</p>
        </Section>
      </div>
    </>
  )
}
