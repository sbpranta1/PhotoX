import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CopyCheck, EyeOff, Loader2, Star, Trash2 } from 'lucide-react'
import { api, ok, thumbUrl, type S } from '../api/client'
import { bytes, localDateTime } from '../lib/format'
import { errMsg, useToast } from '../lib/toast'
import { PageHeader } from '../components/Layout'
import { bulk } from '../components/SelectionBar'
import { Viewer } from '../components/Viewer'
import { Badge, Button, Empty, PageSpinner, confirm, cx } from '../components/ui'

type Group = S['DuplicateGroup']
const LEVELS = [
  { v: 2, label: 'Exact copies only' },
  { v: 5, label: 'Near-identical and edited copies (recommended)' },
  { v: 9, label: 'Similar shots (bursts)' },
]

export function DuplicatesPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const [threshold, setThreshold] = useState(5)
  const q = useQuery({ queryKey: ['duplicates', threshold], queryFn: () => ok(api.GET('/api/duplicates', { params: { query: { threshold } } })) })
  // Per group: which photos to keep. Defaults to the server's suggestion (largest resolution, then file size).
  const [keep, setKeep] = useState<Record<string, Set<string>>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [viewing, setViewing] = useState<{ g: Group; i: number } | null>(null)
  const groups = q.data?.groups ?? []
  const keepOf = (g: Group) => keep[g.key] ?? new Set([g.suggestedKeepId])
  const toggleKeep = (g: Group, id: string) => {
    const k = new Set(keepOf(g)); k.has(id) ? k.delete(id) : k.add(id)
    setKeep({ ...keep, [g.key]: k })
  }
  const extras = useMemo(() => groups.filter((g) => keepOf(g).size > 0).flatMap((g) => g.assets.filter((a) => !keepOf(g).has(a.id)).map((a) => a.id)), [groups, keep]) // eslint-disable-line
  const refresh = () => { qc.invalidateQueries({ queryKey: ['duplicates'] }); qc.invalidateQueries({ queryKey: ['timeline'] }); qc.invalidateQueries({ queryKey: ['usage'] }) }

  const trash = async (ids: string[], key: string) => {
    if (!ids.length) return
    setBusy(key)
    try {
      await bulk(ids, 'trash')
      toast(`Moved ${ids.length} photo${ids.length === 1 ? '' : 's'} to trash`, 'success', { label: 'Undo', run: () => bulk(ids, 'restore').then(refresh) })
      refresh()
    } catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const trashAll = async () => {
    if (!(await confirm({ title: `Move ${extras.length} duplicates to trash?`, body: `In each group the photo marked "Keep" stays. The rest go to trash, where you can restore them for a while.`, confirm: 'Move to trash' }))) return
    trash(extras, 'all')
  }
  const dismiss = async (keys: string[], key: string) => {
    setBusy(key)
    try { await ok(api.POST('/api/duplicates/dismiss', { body: { keys } })); refresh() } catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const resetDismissed = async () => {
    try { await ok(api.POST('/api/duplicates/reset')); toast('Hidden groups are shown again'); refresh() } catch (e) { toast(errMsg(e), 'error') }
  }

  return (
    <div className="pb-16">
      <PageHeader title="Duplicates" sub="Look-alike photos: resized copies, re-saved JPEGs, and shots taken a moment apart. Nothing is deleted until you choose.">
        <select className="input h-9 w-auto py-0" value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} aria-label="How similar">
          {LEVELS.map((l) => <option key={l.v} value={l.v}>{l.label}</option>)}
        </select>
        {groups.length > 0 && <Button variant="danger" onClick={trashAll} loading={busy === 'all'} disabled={!extras.length}><Trash2 className="size-4" />Trash {extras.length} extra{extras.length === 1 ? '' : 's'}</Button>}
      </PageHeader>
      {q.data && q.data.unhashed > 0 && (
        <p className="mx-4 mb-3 flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200 sm:mx-6">
          <Loader2 className="size-4 animate-spin" />{q.data.unhashed.toLocaleString()} photo{q.data.unhashed === 1 ? ' is' : 's are'} still being fingerprinted; more groups may appear.
        </p>
      )}
      {q.data && (
        <p className="mx-4 mb-3 text-xs text-zinc-500 sm:mx-6">
          {q.data.smart
            ? 'Smart search is on, so crops, filtered or brightened copies and burst shots are found too.'
            : 'Tip: turning on Smart search (Admin › Maps, people & sharing) also finds cropped or edited copies and burst shots.'}
        </p>
      )}
      {q.isPending ? <PageSpinner /> : q.isError ? <p className="px-6 text-sm text-red-600">{q.error.message}</p> : groups.length === 0 ? (
        <Empty icon={<CopyCheck className="size-10" />} title="No duplicates found">
          <p>{q.data.hashed.toLocaleString()} photo{q.data.hashed === 1 ? '' : 's'} checked.</p>
          <Button variant="ghost" size="sm" className="mt-3" onClick={resetDismissed}><EyeOff className="size-4" />Show groups I hid</Button>
        </Empty>
      ) : (
        <div className="space-y-4 px-4 sm:px-6">
          <p className="text-sm text-zinc-500">{groups.length} group{groups.length === 1 ? '' : 's'}. Click a photo to mark it Keep or not; the star is our suggestion (largest and best quality).</p>
          {groups.map((g) => {
            const k = keepOf(g)
            const drop = g.assets.filter((a) => !k.has(a.id)).map((a) => a.id)
            return (
              <div key={g.key} className="card p-4">
                <div className="flex gap-3 overflow-x-auto pb-1">
                  {g.assets.map((a, i) => {
                    const kept = k.has(a.id)
                    return (
                      <div key={a.id} className="w-40 shrink-0 sm:w-48">
                        <button onClick={() => toggleKeep(g, a.id)} onDoubleClick={() => setViewing({ g, i })} title="Click to toggle Keep, double-click to view"
                          className={cx('relative block aspect-square w-full overflow-hidden rounded-xl ring-offset-2 transition dark:ring-offset-zinc-900', kept ? 'ring-4 ring-green-500' : 'opacity-60 ring-1 ring-zinc-300 dark:ring-zinc-700')}>
                          <img src={thumbUrl(a.id, 'thumb', a.status)} alt="" loading="lazy" className="size-full object-cover" />
                          <span className={cx('absolute left-2 top-2 flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold', kept ? 'bg-green-600 text-white' : 'bg-black/60 text-white')}>
                            {kept ? <><Check className="size-3" />Keep</> : <><Trash2 className="size-3" />Trash</>}
                          </span>
                          {a.id === g.suggestedKeepId && <Star className="absolute right-2 top-2 size-5 fill-amber-400 text-amber-400 drop-shadow" />}
                        </button>
                        <div className="mt-2 space-y-0.5 text-xs">
                          <div className="truncate font-medium" title={a.originalFilename}>{a.originalFilename}</div>
                          <div className="text-zinc-500">{a.width && a.height ? `${a.width} × ${a.height}` : '?'} · {bytes(a.sizeBytes)}</div>
                          <div className="text-zinc-500">{localDateTime(a.takenAt)}</div>
                          {a.cameraModel && <div className="truncate text-zinc-500">{a.cameraModel}</div>}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                  <Badge>{g.assets.length} photos</Badge>
                  <div className="flex-1" />
                  <Button size="sm" variant="ghost" onClick={() => dismiss([g.key], g.key)} loading={busy === g.key}><EyeOff className="size-4" />Not duplicates</Button>
                  <Button size="sm" variant="danger" onClick={() => trash(drop, 't' + g.key)} loading={busy === 't' + g.key} disabled={!drop.length || !k.size}>
                    <Trash2 className="size-4" />{k.size ? `Trash ${drop.length}` : 'Keep at least one'}
                  </Button>
                </div>
              </div>
            )
          })}
          <div className="flex justify-center"><Button variant="ghost" size="sm" onClick={resetDismissed}><EyeOff className="size-4" />Show groups I hid</Button></div>
        </div>
      )}
      {viewing && <Viewer view="timeline" items={viewing.g.assets} index={viewing.i} onIndex={(i) => setViewing({ ...viewing, i })} onClose={() => setViewing(null)} onChanged={refresh} />}
    </div>
  )
}
