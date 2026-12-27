import { useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArrowLeft, Film, Heart, Images, LogOut, MessageCircle, MoreVertical, Pencil, Plus, Share2, Trash2, Upload, RotateCcw, Users } from 'lucide-react'
import { api, ok, thumbUrl, type Album } from '../api/client'
import { useAuth } from '../lib/auth'
import { errMsg, useToast } from '../lib/toast'
import { useUploads } from '../lib/upload'
import { Timeline, type Who } from '../components/Timeline'
import { Activity } from '../components/Activity'
import { cx } from '../components/ui'
import { PageHeader } from '../components/Layout'
import { Badge, Button, confirm, Empty, Field, Input, Modal, PageSpinner } from '../components/ui'
import { ShareDialog } from '../components/ShareDialog'
import { MemoriesStrip } from '../components/Memories'
import { useDuo } from './Duo'

/** Both / Mine / Partner's switch, shown only while a Duo is active. Kept in the URL (?who=). */
export function useWho() {
  const duo = useDuo().data?.duo
  const [params, setParams] = useSearchParams()
  const active = duo?.status === 'active'
  const raw = params.get('who')
  const who: Who = active && (raw === 'mine' || raw === 'partner') ? raw : 'all'
  const setWho = (w: Who) => { const p = new URLSearchParams(params); w === 'all' ? p.delete('who') : p.set('who', w); setParams(p, { replace: true }) }
  return { who, setWho, partner: active ? duo!.partner : null }
}

export function WhoFilter({ who, setWho, partner }: ReturnType<typeof useWho>) {
  if (!partner) return null
  const opts: { id: Who; label: string }[] = [{ id: 'all', label: 'Both' }, { id: 'mine', label: 'Mine' }, { id: 'partner', label: `${partner.name.split(' ')[0]}'s` }]
  return (
    <div className="inline-flex rounded-full border border-zinc-300 p-0.5 text-sm dark:border-zinc-700" role="radiogroup" aria-label="Whose photos">
      {opts.map((o) => (
        <button key={o.id} role="radio" aria-checked={who === o.id} onClick={() => setWho(o.id)}
          className={cx('rounded-full px-3 py-1 transition', who === o.id ? 'bg-brand-600 text-white dark:bg-brand-500 dark:text-zinc-950' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800')}>{o.label}</button>
      ))}
    </div>
  )
}

export function PhotosPage() {
  const fileRef = useRef<HTMLInputElement>(null)
  const uploads = useUploads()
  const w = useWho()
  return (
    <Timeline view="timeline" who={w.who} header={<>{w.partner && <div className="flex justify-end px-4 pt-3 sm:px-6"><WhoFilter {...w} /></div>}{w.who !== 'partner' && <MemoriesStrip />}</>} empty={w.who === 'partner' ? <Empty icon={<Users className="size-10" />} title={`Nothing from ${w.partner?.name} yet`}>Photos they back up show here.</Empty> : 
      <Empty icon={<Images className="size-10" />} title="Your library is empty">
        <p>Upload photos and videos, or drag a whole folder onto this window.</p>
        <Button variant="primary" className="mt-5" onClick={() => fileRef.current?.click()}><Upload className="size-4" />Upload photos</Button>
        <input ref={fileRef} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => { uploads.add([...(e.target.files ?? [])]); e.target.value = '' }} />
      </Empty>
    } />
  )
}

export const VideosPage = () => (
  <Timeline view="timeline" type="video" header={<PageHeader title="Videos" />} empty={<Empty icon={<Film className="size-10" />} title="No videos yet" />} />
)

export const FavoritesPage = () => (
  <Timeline view="favorites" header={<PageHeader title="Favorites" />} empty={<Empty icon={<Heart className="size-10" />} title="No favorites yet">Tap the heart on any photo to add it here.</Empty>} />
)

export const ArchivePage = () => (
  <Timeline view="archive" header={<PageHeader title="Archive" sub="Archived items are hidden from Photos but stay in albums and search." />} empty={<Empty icon={<Archive className="size-10" />} title="Nothing archived">Archive screenshots, receipts and documents to declutter your timeline.</Empty>} />
)

export function TrashPage() {
  const { info } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const days = info?.trashRetentionDays ?? 30
  const counts = useQuery({ queryKey: ['timeline', 'trash', null, null, 'buckets'], queryFn: () => ok(api.GET('/api/timeline/buckets', { params: { query: { view: 'trash' } } })) })
  const total = counts.data?.reduce((s, b) => s + b.count, 0) ?? 0
  const empty = async () => {
    if (!(await confirm({ title: 'Empty trash?', body: `All ${total} items will be permanently deleted. This can't be undone.`, confirm: 'Empty trash', danger: true }))) return
    try { const r = await ok(api.POST('/api/trash/empty')); toast(`Deleted ${r.affected} items`); qc.invalidateQueries({ queryKey: ['timeline'] }); qc.invalidateQueries({ queryKey: ['usage'] }) } catch (e) { toast(errMsg(e), 'error') }
  }
  const restore = async () => {
    try { const r = await ok(api.POST('/api/trash/restore-all')); toast(`Restored ${r.affected} items`); qc.invalidateQueries({ queryKey: ['timeline'] }) } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <Timeline view="trash"
      header={<PageHeader title="Trash" sub={`Items in trash are deleted forever after ${days} days.`}>
        {total > 0 && <><Button onClick={restore}><RotateCcw className="size-4" />Restore all</Button><Button variant="danger" onClick={empty}><Trash2 className="size-4" />Empty trash</Button></>}
      </PageHeader>}
      empty={<Empty icon={<Trash2 className="size-10" />} title="Trash is empty" />} />
  )
}

export function AlbumsPage() {
  const q = useQuery({ queryKey: ['albums'], queryFn: () => ok(api.GET('/api/albums')) })
  const [creating, setCreating] = useState(false)
  const mine = (q.data ?? []).filter((a) => a.role === 'owner')
  const shared = (q.data ?? []).filter((a) => a.role !== 'owner')
  return (
    <div className="pb-16">
      <PageHeader title="Albums"><Button onClick={() => setCreating(true)}><Plus className="size-4" />New album</Button></PageHeader>
      {q.isPending ? <PageSpinner /> : q.data?.length === 0 ? (
        <Empty icon={<Images className="size-10" />} title="No albums yet">Select photos in your timeline and choose "Add to album", or create an empty one.</Empty>
      ) : (
        <>
          {mine.length > 0 && <AlbumGrid items={mine} />}
          {shared.length > 0 && (
            <>
              <h2 className="flex items-center gap-2 px-4 pb-3 pt-8 text-lg font-semibold tracking-tight sm:px-6"><Users className="size-5 text-zinc-400" />Shared with me</h2>
              <AlbumGrid items={shared} />
            </>
          )}
        </>
      )}
      <CreateAlbum open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}

function AlbumGrid({ items }: { items: Album[] }) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-6 px-4 sm:grid-cols-3 sm:px-6 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
      {items.map((a) => (
        <Link key={a.id} to={`/albums/${a.id}`} className="group">
          <div className="relative aspect-square overflow-hidden rounded-2xl bg-zinc-100 dark:bg-zinc-900">
            {a.coverAssetId ? <img src={thumbUrl(a.coverAssetId)} alt="" loading="lazy" className="size-full object-cover transition duration-300 group-hover:scale-105" />
              : <div className="flex size-full items-center justify-center text-zinc-400"><Images className="size-10" /></div>}
            {a.role === 'owner' && (a.memberCount > 0 || a.sharedLinkCount > 0) && (
              <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white" title="Shared">
                <Share2 className="size-3" />{a.memberCount > 0 ? a.memberCount : ''}
              </span>
            )}
          </div>
          <div className="mt-2 truncate text-sm font-medium">{a.title || 'Untitled album'}</div>
          <div className="text-xs text-zinc-500">{a.assetCount} item{a.assetCount === 1 ? '' : 's'}{a.role !== 'owner' && ` · ${a.ownerName}`}</div>
        </Link>
      ))}
    </div>
  )
}

function CreateAlbum({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const [title, setTitle] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    try { const a = await ok(api.POST('/api/albums', { body: { title } })); qc.invalidateQueries({ queryKey: ['albums'] }); onClose(); setTitle(''); nav(`/albums/${a.id}`) } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <Modal open={open} onClose={onClose} title="New album">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Title"><Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Summer trip 2025" /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Create</Button></div>
      </form>
    </Modal>
  )
}

export function AlbumPage() {
  const { id } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const uploads = useUploads()
  const fileRef = useRef<HTMLInputElement>(null)
  const q = useQuery({ queryKey: ['albums', id], queryFn: () => ok(api.GET('/api/albums/{id}', { params: { path: { id: id! } } })) })
  const [edit, setEdit] = useState(false)
  const [share, setShare] = useState(false)
  const [menu, setMenu] = useState(false)
  const [talk, setTalk] = useState(false)
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  if (q.isPending) return <PageSpinner />
  if (q.isError) return <Empty icon={<Images className="size-10" />} title="Album not found"><Link to="/albums" className="text-brand-600">Back to albums</Link></Empty>
  const a = q.data
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    try { await ok(api.PATCH('/api/albums/{id}', { params: { path: { id: a.id } }, body: { title, description: desc || null } })); qc.invalidateQueries({ queryKey: ['albums'] }); setEdit(false) } catch (e) { toast(errMsg(e), 'error') }
  }
  const del = async () => {
    setMenu(false)
    if (!(await confirm({ title: 'Delete album?', body: 'The photos stay in your library; only the album is removed.', confirm: 'Delete album', danger: true }))) return
    try { await ok(api.DELETE('/api/albums/{id}', { params: { path: { id: a.id } } })); qc.invalidateQueries({ queryKey: ['albums'] }); nav('/albums') } catch (e) { toast(errMsg(e), 'error') }
  }
  const leave = async () => {
    setMenu(false)
    if (!(await confirm({ title: 'Leave this album?', body: `You won't see it any more. Photos you added are removed from the album but stay in your library.`, confirm: 'Leave album', danger: true }))) return
    try { await ok(api.POST('/api/albums/{id}/leave', { params: { path: { id: a.id } } })); qc.invalidateQueries({ queryKey: ['albums'] }); nav('/albums') } catch (e) { toast(errMsg(e), 'error') }
  }
  const owner = a.role === 'owner'
  const canAdd = a.role !== 'viewer'
  const shared = !owner || a.memberCount > 0
  const range = a.startDate && a.endDate ? [a.startDate, a.endDate].map((d) => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })) : null
  return (
    <>
      <Timeline view="album" albumId={a.id}
        header={
          <div className="px-4 pb-2 pt-2 sm:px-6">
            <Link to="/albums" className="mb-2 inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"><ArrowLeft className="size-4" />Albums</Link>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h1 className="text-3xl font-semibold tracking-tight">{a.title || 'Untitled album'}</h1>
                <div className="mt-1 text-sm text-zinc-500">{range && (range[0] === range[1] ? range[0] : `${range[0]} – ${range[1]}`)}{range && ' · '}{a.assetCount} items</div>
                {!owner && <div className="mt-2 flex items-center gap-2 text-sm text-zinc-500"><Users className="size-4" />Shared by {a.ownerName}<Badge tone="blue">{a.role === 'contributor' ? 'You can add photos' : 'View only'}</Badge></div>}
                {a.description && <p className="mt-2 max-w-2xl text-sm text-zinc-600 dark:text-zinc-300">{a.description}</p>}
              </div>
              {shared && <Button variant={talk ? 'subtle' : 'secondary'} aria-pressed={talk} onClick={() => setTalk((t) => !t)}><MessageCircle className="size-4" /><span className="hidden sm:inline">Comments</span></Button>}
              {owner && <Button onClick={() => setShare(true)}><Share2 className="size-4" /><span className="hidden sm:inline">Share</span>{a.memberCount > 0 && <span className="text-xs text-zinc-500">{a.memberCount}</span>}</Button>}
              {canAdd && <Button onClick={() => fileRef.current?.click()}><Upload className="size-4" /><span className="hidden sm:inline">Add photos</span></Button>}
              <input ref={fileRef} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => { uploads.add([...(e.target.files ?? [])], { albumId: a.id }); e.target.value = '' }} />
              <div className="relative">
                <Button size="icon" variant="ghost" aria-label="More" onClick={() => setMenu((m) => !m)}><MoreVertical className="size-5" /></Button>
                {menu && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
                    <div className="absolute right-0 z-50 mt-1 w-48 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
                      {owner ? (
                        <>
                          <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setMenu(false); setTitle(a.title); setDesc(a.description ?? ''); setEdit(true) }}><Pencil className="size-4" />Edit details</button>
                          <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setMenu(false); setShare(true) }}><Share2 className="size-4" />Share</button>
                          <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-red-600 hover:bg-zinc-100 dark:text-red-400 dark:hover:bg-zinc-800" onClick={del}><Trash2 className="size-4" />Delete album</button>
                        </>
                      ) : (
                        <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-red-600 hover:bg-zinc-100 dark:text-red-400 dark:hover:bg-zinc-800" onClick={leave}><LogOut className="size-4" />Leave album</button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
            {talk && shared && (
              <div className="mt-4 flex max-h-[28rem] max-w-2xl flex-col rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800">
                <Activity albumId={a.id} isOwner={owner} />
              </div>
            )}
          </div>
        }
        empty={<Empty icon={<Images className="size-10" />} title="This album is empty">{canAdd ? 'Select photos in Photos and choose "Add to album", or upload straight into it.' : 'Nothing has been added yet.'}</Empty>} />
      {owner && <ShareDialog open={share} onClose={() => setShare(false)} album={a} />}
      <Modal open={edit} onClose={() => setEdit(false)} title="Edit album">
        <form onSubmit={save} className="space-y-4">
          <Field label="Title"><Input autoFocus required value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label="Description"><textarea className="input min-h-24" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button><Button type="submit" variant="primary">Save</Button></div>
        </form>
      </Modal>
    </>
  )
}
