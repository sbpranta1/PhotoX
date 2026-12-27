import { useCallback, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, Eye, EyeOff, Image as ImageIcon, Merge, MoreVertical, Pencil, UserRound, Users } from 'lucide-react'
import { api, ok, type S } from '../api/client'
import { AssetGrid } from '../components/AssetGrid'
import { PageHeader } from '../components/Layout'
import { SelectionBar } from '../components/SelectionBar'
import { Viewer } from '../components/Viewer'
import { Button, confirm, Empty, Modal, PageSpinner, Spinner, cx } from '../components/ui'
import { errMsg, useToast } from '../lib/toast'
import { useAuth } from '../lib/auth'

export type Person = S['Person']

export const faceThumbUrl = (faceId: string) => `/api/faces/${faceId}/thumbnail`
const photos = (n: number) => `${n.toLocaleString()} photo${n === 1 ? '' : 's'}`

export const usePeople = (includeHidden = false) => useQuery({
  queryKey: ['people', { includeHidden }],
  queryFn: () => ok(api.GET('/api/people', { params: { query: includeHidden ? { includeHidden: 'true' as const } : {} } })),
  staleTime: 60_000,
})

/** The round face with a name under it, used in the Explore row and the People grid. */
export function PersonTile({ p, size = 'md' }: { p: Person; size?: 'md' | 'lg' }) {
  const dim = size === 'lg' ? 'size-24 sm:size-28' : 'size-20'
  return (
    <Link to={`/people/${p.id}`} className="group flex w-24 shrink-0 flex-col items-center gap-2 sm:w-28" title={p.name ?? 'Add a name'}>
      <span className={cx('relative overflow-hidden rounded-full bg-zinc-200 ring-1 ring-black/5 transition group-hover:ring-2 group-hover:ring-brand-500 dark:bg-zinc-800 dark:ring-white/10', dim)}>
        {p.coverFaceId
          ? <img src={faceThumbUrl(p.coverFaceId)} alt="" loading="lazy" className="size-full object-cover" />
          : <UserRound className="size-full p-5 text-zinc-400" />}
        {p.isHidden && <span className="absolute inset-x-0 bottom-0 flex justify-center bg-black/55 py-0.5"><EyeOff className="size-3 text-white" /></span>}
      </span>
      <span className="w-full text-center">
        <span className={cx('block truncate text-sm', p.name ? 'font-medium' : 'text-brand-600 dark:text-brand-400')}>{p.name ?? 'Add a name'}</span>
        <span className="block text-xs text-zinc-500">{p.photoCount.toLocaleString()}</span>
      </span>
    </Link>
  )
}

/** The "People" strip at the top of Explore. Renders nothing at all while the feature is off. */
export function PeopleRow() {
  const q = usePeople()
  const d = q.data
  if (!d?.enabled || !d.people.length) return null
  return (
    <section className="px-4 pb-6 sm:px-6">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-zinc-500"><Users className="size-4" />People</h2>
        {d.people.length > 8 && <Link to="/people" className="text-sm text-brand-600 hover:underline dark:text-brand-400">See all</Link>}
      </div>
      <div className="no-scrollbar flex gap-3 overflow-x-auto pb-1">
        {d.people.slice(0, 20).map((p) => <PersonTile key={p.id} p={p} />)}
      </div>
    </section>
  )
}

/** Shown instead of the people grid when nobody has switched face grouping on. */
function OffState() {
  const admin = useAuth().user?.role === 'admin'
  return (
    <Empty icon={<Users className="size-10" />} title="Face grouping is off">
      {admin
        ? <>Finding faces is optional and runs entirely on this server. <Link to="/admin/maps" className="text-brand-600 hover:underline dark:text-brand-400">Turn it on in Admin &rsaquo; Maps, people &amp; sharing</Link>.</>
        : 'Ask the person who runs this server if you would like photos grouped by who is in them.'}
    </Empty>
  )
}

export function PeoplePage() {
  const [showHidden, setShowHidden] = useState(false)
  const q = usePeople(showHidden)
  if (q.isPending) return <PageSpinner />
  const d = q.data
  const hiddenCount = d?.people.filter((p) => p.isHidden).length ?? 0
  return (
    <div className="pb-16">
      <PageHeader title="People" sub={d?.enabled ? `${(d.people.length).toLocaleString()} ${d.people.length === 1 ? 'person' : 'people'} found in your photos` : 'Group photos by who is in them'} />
      {!d?.enabled ? <OffState /> : !d.people.length ? (
        <Empty icon={<Users className="size-10" />} title="No people yet">Faces are found as photos are looked through. Come back once a few more photos have been added.</Empty>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 px-4 pb-4 sm:px-6">
            <Button size="sm" variant={showHidden ? 'subtle' : 'ghost'} aria-pressed={showHidden} onClick={() => setShowHidden((v) => !v)}>
              {showHidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}{showHidden ? 'Hiding nobody' : 'Show hidden people'}
              {!showHidden && hiddenCount > 0 && <span className="text-xs text-zinc-500">{hiddenCount}</span>}
            </Button>
          </div>
          <div className="flex flex-wrap gap-4 px-4 sm:px-6">
            {d.people.map((p) => <PersonTile key={p.id} p={p} size="lg" />)}
          </div>
        </>
      )}
    </div>
  )
}

export function PersonPage() {
  const { id } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [menu, setMenu] = useState(false)
  const [merging, setMerging] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const [sel, setSel] = useState<Set<string>>(() => new Set())
  const toggle = useCallback((x: string) => setSel((s) => { const n = new Set(s); n.has(x) ? n.delete(x) : n.add(x); return n }), [])

  const person = useQuery({ queryKey: ['people', id], queryFn: () => ok(api.GET('/api/people/{id}', { params: { path: { id: id! } } })) })
  const res = useInfiniteQuery({
    queryKey: ['people', id, 'assets'], initialPageParam: 0, enabled: !!id,
    queryFn: ({ pageParam }) => ok(api.GET('/api/people/{id}/assets', { params: { path: { id: id! }, query: { limit: 200, cursor: pageParam } } })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
  const items = useMemo(() => res.data?.pages.flatMap((p) => p.items) ?? [], [res.data])
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['people'] })
    qc.invalidateQueries({ queryKey: ['timeline'] })
  }

  if (person.isPending) return <PageSpinner />
  if (person.isError) return <Empty icon={<Users className="size-10" />} title="Person not found"><Link to="/people" className="text-brand-600">Back to People</Link></Empty>
  const p = person.data

  const patch = async (body: { name?: string | null; isHidden?: boolean }) => {
    try { await ok(api.PATCH('/api/people/{id}', { params: { path: { id: p.id } }, body })); refresh() } catch (e) { toast(errMsg(e), 'error') }
  }
  const hide = async () => {
    setMenu(false)
    if (!p.isHidden && !(await confirm({ title: 'Hide this person?', body: 'They stop showing in People. Their photos stay exactly where they are.', confirm: 'Hide' }))) return
    await patch({ isHidden: !p.isHidden })
  }

  return (
    <div className="pb-16">
      {sel.size > 0 && <SelectionBar view="timeline" ids={[...sel]} items={items} onClear={() => setSel(new Set())} onDone={refresh} />}
      <div className="px-4 pb-2 pt-2 sm:px-6">
        <Link to="/people" className="mb-2 inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"><ArrowLeft className="size-4" />People</Link>
        <div className="flex items-start gap-3">
          <span className="size-16 shrink-0 overflow-hidden rounded-full bg-zinc-200 ring-1 ring-black/5 dark:bg-zinc-800 dark:ring-white/10">
            {p.coverFaceId ? <img src={faceThumbUrl(p.coverFaceId)} alt="" className="size-full object-cover" /> : <UserRound className="size-full p-4 text-zinc-400" />}
          </span>
          <div className="min-w-0 flex-1">
            {editing ? (
              <form onSubmit={(e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get('name') ?? '').trim(); setEditing(false); patch({ name: v || null }) }}>
                <div className="flex items-center gap-2">
                  <input name="name" autoFocus defaultValue={p.name ?? ''} maxLength={100} placeholder="Add a name" className="input max-w-xs" />
                  <Button type="submit" variant="primary" size="icon" aria-label="Save name"><Check className="size-4" /></Button>
                </div>
              </form>
            ) : (
              <button onClick={() => setEditing(true)} className="group flex items-center gap-2 text-left">
                <h1 className={cx('text-3xl font-semibold tracking-tight', !p.name && 'text-brand-600 dark:text-brand-400')}>{p.name ?? 'Add a name'}</h1>
                <Pencil className="size-4 text-zinc-400 opacity-0 transition group-hover:opacity-100" />
              </button>
            )}
            <div className="mt-1 text-sm text-zinc-500">{photos(p.photoCount)}{p.isHidden && ' · Hidden'}</div>
          </div>
          <div className="relative">
            <Button size="icon" variant="ghost" aria-label="More" onClick={() => setMenu((m) => !m)}><MoreVertical className="size-5" /></Button>
            {menu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
                <div className="absolute right-0 z-50 mt-1 w-52 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
                  <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setMenu(false); setMerging(true) }}><Merge className="size-4" />Merge with…</button>
                  <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={hide}>{p.isHidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}{p.isHidden ? 'Show again' : 'Hide this person'}</button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {res.isPending ? <PageSpinner /> : items.length === 0 ? (
        <Empty icon={<ImageIcon className="size-10" />} title="No photos">Every photo of this person has been removed or trashed.</Empty>
      ) : (
        <div className="px-2 sm:px-4">
          <AssetGrid items={items} onOpen={setViewing} sel={sel} onToggle={toggle} />
          {res.hasNextPage && <div className="flex justify-center py-6"><Button onClick={() => res.fetchNextPage()} loading={res.isFetchingNextPage}>Show more</Button></div>}
        </div>
      )}
      {viewing != null && items[viewing] && (
        <Viewer view="timeline" items={items} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} onChanged={refresh} />
      )}
      <MergeDialog open={merging} from={p} onClose={() => setMerging(false)} onMerged={(intoId) => { refresh(); nav(`/people/${intoId}`, { replace: true }) }} />
    </div>
  )
}

/** Pick who this person really is. The faces move across; the name of the person kept wins. */
function MergeDialog({ open, from, onClose, onMerged }: { open: boolean; from: Person; onClose: () => void; onMerged: (intoId: string) => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const q = usePeople(true)
  const others = (q.data?.people ?? []).filter((p) => p.id !== from.id)
  const merge = async (into: Person) => {
    const named = from.name && into.name
    if (named && !(await confirm({
      title: `Merge ${from.name} into ${into.name}?`,
      body: 'Both have a name, so check they really are the same person. The faces move across and this person goes away.',
      confirm: 'Merge', danger: true,
    }))) return
    setBusy(into.id)
    try { await ok(api.POST('/api/people/{id}/merge', { params: { path: { id: from.id } }, body: { intoId: into.id } })); onClose(); onMerged(into.id) }
    catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  return (
    <Modal open={open} onClose={onClose} title={`Merge ${from.name ?? 'this person'} with…`}>
      {q.isPending ? <div className="flex justify-center p-6"><Spinner /></div> : !others.length ? (
        <p className="text-sm text-zinc-500">There is nobody else to merge with yet.</p>
      ) : (
        <ul className="max-h-96 space-y-1 overflow-y-auto">
          {others.map((p) => (
            <li key={p.id}>
              <button disabled={!!busy} onClick={() => merge(p)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800">
                <span className="size-10 shrink-0 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  {p.coverFaceId ? <img src={faceThumbUrl(p.coverFaceId)} alt="" loading="lazy" className="size-full object-cover" /> : <UserRound className="size-full p-2 text-zinc-400" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.name ?? 'Unnamed person'}</span>
                  <span className="block text-xs text-zinc-500">{photos(p.photoCount)}{p.isHidden && ' · hidden'}</span>
                </span>
                {busy === p.id && <Spinner className="size-4" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

/** "People in this photo" for the viewer's info panel. */
export function AssetPeople({ assetId, onChanged }: { assetId: string; onChanged: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const people = usePeople(true)
  const faces = useQuery({ queryKey: ['asset', assetId, 'faces'], queryFn: () => ok(api.GET('/api/assets/{id}/faces', { params: { path: { id: assetId } } })) })
  const [naming, setNaming] = useState<string | null>(null)
  if (!people.data?.enabled || !faces.data?.length) return null
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['asset', assetId, 'faces'] })
    qc.invalidateQueries({ queryKey: ['people'] })
    onChanged()
  }
  const remove = async (faceId: string) => {
    if (!(await confirm({ title: 'Not them?', body: 'The face is taken out of this person and will not be put back automatically.', confirm: 'Remove' }))) return
    try { await ok(api.DELETE('/api/faces/{id}/person', { params: { path: { id: faceId } } })); refresh() } catch (e) { toast(errMsg(e), 'error') }
  }
  const assign = async (faceId: string, body: { personId?: string; name?: string }) => {
    try { await ok(api.PUT('/api/faces/{id}/person', { params: { path: { id: faceId } }, body })); setNaming(null); refresh() } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <div className="py-3">
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">People in this photo</div>
      <div className="flex flex-wrap gap-2">
        {faces.data.map((f) => (
          <span key={f.id} className="flex items-center gap-2 rounded-full border border-zinc-200 py-1 pl-1 pr-1 text-sm dark:border-zinc-700">
            <img src={faceThumbUrl(f.id)} alt="" loading="lazy" className="size-8 rounded-full bg-zinc-200 object-cover dark:bg-zinc-800" />
            {f.personId
              ? <Link to={`/people/${f.personId}`} className="max-w-28 truncate pr-1 hover:underline">{f.personName ?? 'Unnamed'}</Link>
              : <button onClick={() => setNaming(f.id)} className="pr-1 text-brand-600 hover:underline dark:text-brand-400">Who is this?</button>}
            <button onClick={() => f.personId ? remove(f.id) : setNaming(f.id)} aria-label={f.personId ? 'Not them' : 'Name this face'}
              className="rounded-full p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200">
              {f.personId ? <EyeOff className="size-3.5" /> : <Pencil className="size-3.5" />}
            </button>
          </span>
        ))}
      </div>
      <Modal open={!!naming} onClose={() => setNaming(null)} title="Who is this?">
        <form className="mb-4 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get('name') ?? '').trim(); if (v && naming) assign(naming, { name: v }) }}>
          <input name="name" autoFocus maxLength={100} placeholder="New person's name" className="input" />
          <Button type="submit" variant="primary">Add</Button>
        </form>
        {!!people.data.people.length && (
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {people.data.people.map((p) => (
              <li key={p.id}>
                <button onClick={() => naming && assign(naming, { personId: p.id })} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <span className="size-9 shrink-0 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                    {p.coverFaceId ? <img src={faceThumbUrl(p.coverFaceId)} alt="" loading="lazy" className="size-full object-cover" /> : <UserRound className="size-full p-2 text-zinc-400" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm">{p.name ?? 'Unnamed person'}</span>
                  <span className="text-xs text-zinc-500">{p.photoCount.toLocaleString()}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </div>
  )
}
