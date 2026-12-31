import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CirclePlay, RefreshCw, RotateCcw, Trash2, Wand2 } from 'lucide-react'
import { api, ok } from '../../api/client'
import { ago, dateTime, num } from '../../lib/format'
import { errMsg, useToast } from '../../lib/toast'
import { Badge, Button, PageSpinner, Section, Spinner, confirm } from '../../components/ui'

const labels: Record<string, string> = {
  'asset.process': 'Process upload', 'backup.run': 'Backup', 'storage.move': 'Move library', 'trash.purge': 'Empty old trash', maintenance: 'Maintenance', 'user.delete': 'Delete user data',
  'storage.dedupe': 'Merge identical files', 'duo.merge': 'Duo: merge identical files', 'duo.autosave': 'Duo: save partner photos',
  'images.meta': 'Read photo details again', 'livephotos.backfill': 'Pair Live Photos',
}
const label = (t: string) => labels[t] ?? t

export function AdminJobs() {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['admin', 'jobs'], queryFn: () => ok(api.GET('/api/admin/jobs')), refetchInterval: (q) => (q.state.data?.active.length ? 2000 : 10_000) })
  const [busy, setBusy] = useState<string | null>(null)
  if (q.isPending) return <PageSpinner />
  if (q.isError) return <p className="text-sm text-red-600">{q.error.message}</p>
  const { counts, active, failed } = q.data

  const types = [...new Set(counts.map((c) => c.type))].sort()
  const count = (type: string, status: string) => counts.find((c) => c.type === type && c.status === status)?.count ?? 0

  const act = async (key: string, fn: () => Promise<{ affected: number }>, msg: (n: number) => string) => {
    setBusy(key)
    try { const r = await fn(); toast(msg(r.affected)); qc.invalidateQueries({ queryKey: ['admin', 'jobs'] }) } catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const reprocess = async (scope: 'missing' | 'failed' | 'all') => {
    if (scope === 'all' && !(await confirm({ title: 'Reprocess the whole library?', body: 'Thumbnails and metadata are regenerated for every photo and video. On a large library this keeps the server busy for hours.', confirm: 'Reprocess all' }))) return
    act('re-' + scope, () => ok(api.POST('/api/admin/jobs/reprocess', { body: { scope } })), (n) => `${num(n)} item${n === 1 ? '' : 's'} queued`)
  }

  return (
    <>
      <Section title="Queue" actions={<Button size="sm" variant="ghost" onClick={() => q.refetch()}><RefreshCw className="size-4" /></Button>}>
        {!types.length ? <p className="text-sm text-zinc-500">No jobs have run yet.</p> : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Job</th><th>Queued</th><th>Running</th><th>Done</th><th>Failed</th></tr></thead>
              <tbody>{types.map((t) => (
                <tr key={t}><td className="font-medium">{label(t)}</td><td>{num(count(t, 'queued'))}</td><td>{num(count(t, 'running'))}</td><td>{num(count(t, 'done'))}</td>
                  <td>{count(t, 'failed') ? <Badge tone="red">{num(count(t, 'failed'))}</Badge> : 0}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Maintenance" description="Regenerate thumbnails, previews and metadata, for example after a crash or after upgrading PhotoX.">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => reprocess('missing')} loading={busy === 're-missing'}><Wand2 className="size-4" />Missing thumbnails</Button>
          <Button onClick={() => reprocess('failed')} loading={busy === 're-failed'}><RotateCcw className="size-4" />Failed items</Button>
          <Button variant="ghost" onClick={() => reprocess('all')} loading={busy === 're-all'}>Everything</Button>
          <Button variant="ghost" title="Reads the date, camera and place of iPhone photos again, then matches each Live Photo with its video" loading={busy === 'live'}
            onClick={() => act('live', () => ok(api.POST('/api/admin/live-photos/backfill')).then((r) => ({ affected: r.queued ? 1 : 0 })), (n) => (n ? 'Started. Live Photos appear as they are paired.' : 'Already running'))}>
            <CirclePlay className="size-4" />Pair Live Photos
          </Button>
        </div>
      </Section>

      <Section title={`Active (${active.length})`}>
        {!active.length ? <p className="text-sm text-zinc-500">Nothing running. The queue is idle.</p> : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>#</th><th>Job</th><th>Status</th><th>Progress</th><th>Queued</th></tr></thead>
              <tbody>{active.map((j) => (
                <tr key={j.id}><td className="text-zinc-500">{j.id}</td><td>{label(j.type)}</td>
                  <td><Badge tone={j.status === 'running' ? 'blue' : 'zinc'}>{j.status === 'running' && <Spinner className="size-3" />}{j.status}</Badge></td>
                  <td className="max-w-xs truncate text-xs text-zinc-500">{progressText(j.progress)}</td>
                  <td title={dateTime(j.createdAt)}>{ago(j.createdAt)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title={`Failed (${failed.length})`} actions={failed.length ? <>
        <Button size="sm" onClick={() => act('retry', () => ok(api.POST('/api/admin/jobs/retry-failed')), (n) => `${num(n)} job${n === 1 ? '' : 's'} queued again`)} loading={busy === 'retry'}><RotateCcw className="size-4" />Retry all</Button>
        <Button size="sm" variant="ghost" onClick={() => act('clear', () => ok(api.POST('/api/admin/jobs/clear-failed')), (n) => `${num(n)} cleared`)} loading={busy === 'clear'}><Trash2 className="size-4" />Clear</Button>
      </> : undefined}>
        {!failed.length ? <p className="text-sm text-zinc-500">No failed jobs.</p> : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>#</th><th>Job</th><th>Attempts</th><th>Error</th><th>When</th></tr></thead>
              <tbody>{failed.map((j) => (
                <tr key={j.id}><td className="text-zinc-500">{j.id}</td><td>{label(j.type)}</td><td>{j.attempts}/{j.maxAttempts}</td>
                  <td className="max-w-md truncate text-xs text-red-700 dark:text-red-300" title={j.error ?? ''}>{j.error}</td>
                  <td title={dateTime(j.finishedAt)}>{ago(j.finishedAt)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  )
}

function progressText(p: unknown) {
  if (p == null) return ''
  if (typeof p === 'number') return `${Math.round(p * 100)}%`
  if (typeof p === 'object') {
    const o = p as Record<string, unknown>
    if (typeof o.done === 'number' && typeof o.total === 'number') return `${num(o.done)} / ${num(o.total)}${o.message ? ` · ${o.message}` : ''}`
    if (typeof o.percent === 'number') return `${Math.round(o.percent)}%${o.message ? ` · ${o.message}` : ''}`
    if (typeof o.message === 'string') return o.message
  }
  return JSON.stringify(p)
}
