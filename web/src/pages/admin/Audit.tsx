import { Fragment, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { api, ok, type S } from '../../api/client'
import { ago, dateTime } from '../../lib/format'
import { Badge, Button, PageSpinner, Section, Spinner } from '../../components/ui'

type Entry = S['AuditEntry']
const PAGE = 100
const filters: [string, string][] = [['', 'Everything'], ['auth.', 'Sign-ins'], ['user.', 'Account changes'], ['admin.', 'Admin actions'], ['backup.', 'Backups'], ['storage.', 'Storage']]
const tone = (a: string): 'red' | 'amber' | 'green' | 'blue' | 'zinc' =>
  /fail|denied|locked|error|invalid/.test(a) ? 'red' : /delete|disable|revoke|remove/.test(a) ? 'amber' : /success|login|created|enabled/.test(a) ? 'green' : a.startsWith('admin.') ? 'blue' : 'zinc'

export function AdminAudit() {
  const [action, setAction] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const q = useInfiniteQuery({
    queryKey: ['admin', 'audit', action],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => ok(api.GET('/api/admin/audit', { params: { query: { limit: PAGE, before: pageParam, action: action || undefined } } })),
    getNextPageParam: (last: Entry[]) => (last.length === PAGE ? last[last.length - 1].id : undefined),
  })
  const rows = q.data?.pages.flat() ?? []
  return (
    <Section title="Audit log" description="Sign-ins, security changes and admin actions. Kept on the server; useful if you ever suspect someone else got into an account."
      actions={<>
        <select className="input h-8 py-0 text-xs" value={action} onChange={(e) => setAction(e.target.value)}>{filters.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <Button size="sm" variant="ghost" onClick={() => q.refetch()}><RefreshCw className="size-4" /></Button>
      </>}>
      {q.isPending ? <PageSpinner /> : q.isError ? <p className="text-sm text-red-600">{q.error.message}</p> : !rows.length ? <p className="text-sm text-zinc-500">No entries.</p> : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>When</th><th>Event</th><th>User</th><th>Target</th><th>IP</th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <Fragment key={e.id}>
                  <tr className="cursor-pointer" onClick={() => setOpen(open === e.id ? null : e.id)}>
                    <td title={dateTime(e.createdAt)} className="whitespace-nowrap">{ago(e.createdAt)}</td>
                    <td><Badge tone={tone(e.action)}>{e.action}</Badge></td>
                    <td className="max-w-48 truncate" title={e.userEmail ?? ''}>{e.userName ?? e.userEmail ?? <span className="text-zinc-400">system</span>}</td>
                    <td className="max-w-48 truncate text-xs text-zinc-500">{e.targetType ? `${e.targetType}${e.targetId ? ` ${e.targetId.slice(0, 8)}` : ''}` : ''}</td>
                    <td className="font-mono text-xs text-zinc-500">{e.ip ?? ''}</td>
                  </tr>
                  {open === e.id && e.details != null && (
                    <tr><td colSpan={5}><pre className="overflow-x-auto rounded-lg bg-zinc-50 p-3 text-xs dark:bg-zinc-800/50">{JSON.stringify(e.details, null, 2)}</pre></td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.hasNextPage && <div className="mt-4 flex justify-center"><Button size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load older</Button></div>}
      {q.isFetching && !q.isFetchingNextPage && !q.isPending && <div className="mt-2 flex justify-center"><Spinner className="size-4" /></div>}
    </Section>
  )
}
