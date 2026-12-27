import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, ExternalLink, Link2, Lock, Trash2, UserPlus, Users } from 'lucide-react'
import { api, ok, shareLinkUrl, type Album, type SharedLink } from '../api/client'
import { useAuth } from '../lib/auth'
import { errMsg, useToast } from '../lib/toast'
import { Badge, Button, Field, Input, Modal, Spinner, Switch, confirm, cx } from './ui'

const EXPIRY = [
  { v: 0, label: 'Never' }, { v: 1, label: '1 day' }, { v: 7, label: '1 week' }, { v: 30, label: '30 days' }, { v: 90, label: '90 days' }, { v: 365, label: '1 year' },
]

export function useCopy() {
  const toast = useToast()
  return (text: string) => navigator.clipboard.writeText(text).then(() => toast('Link copied'), () => toast('Could not copy; select the link and copy it by hand', 'error'))
}

/** Share an album (with family members and/or by public link), or a selection of photos by public link. */
export function ShareDialog({ open, onClose, album, assetIds, onDone }: { open: boolean; onClose: () => void; album?: Album; assetIds?: string[]; onDone?: () => void }) {
  const [tab, setTab] = useState<'people' | 'link'>(album ? 'people' : 'link')
  const title = album ? `Share "${album.title || 'Untitled album'}"` : `Share ${assetIds?.length ?? 0} item${assetIds?.length === 1 ? '' : 's'}`
  return (
    <Modal open={open} onClose={onClose} title={title} wide>
      {album && (
        <div className="mb-4 flex gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800">
          {([['people', 'Family members', Users], ['link', 'Public link', Link2]] as const).map(([k, l, I]) => (
            <button key={k} onClick={() => setTab(k)} className={cx('flex flex-1 items-center justify-center gap-2 rounded-lg py-2 text-sm font-medium transition', tab === k ? 'bg-white shadow-sm dark:bg-zinc-900' : 'text-zinc-500')}>
              <I className="size-4" />{l}
            </button>
          ))}
        </div>
      )}
      {album && tab === 'people' ? <Members album={album} /> : <PublicLinks album={album} assetIds={assetIds} onDone={onDone} />}
    </Modal>
  )
}

function Members({ album }: { album: Album }) {
  const qc = useQueryClient()
  const toast = useToast()
  const members = useQuery({ queryKey: ['albums', album.id, 'members'], queryFn: () => ok(api.GET('/api/albums/{id}/members', { params: { path: { id: album.id } } })) })
  const dir = useQuery({ queryKey: ['users', 'directory'], queryFn: () => ok(api.GET('/api/users/directory')), staleTime: 60_000 })
  const [pick, setPick] = useState<string[]>([])
  const [role, setRole] = useState<'viewer' | 'contributor'>('viewer')
  const [busy, setBusy] = useState(false)
  const has = new Set((members.data ?? []).map((m) => m.userId))
  const candidates = (dir.data ?? []).filter((u) => !has.has(u.id))
  const done = (list: unknown) => { qc.setQueryData(['albums', album.id, 'members'], list); qc.invalidateQueries({ queryKey: ['albums'] }) }
  const add = async () => {
    setBusy(true)
    try { done(await ok(api.POST('/api/albums/{id}/members', { params: { path: { id: album.id } }, body: { userIds: pick, role } }))); setPick([]); toast('Shared') } catch (e) { toast(errMsg(e), 'error') }
    setBusy(false)
  }
  const change = async (userId: string, r: 'viewer' | 'contributor') => {
    try { done(await ok(api.PATCH('/api/albums/{id}/members/{userId}', { params: { path: { id: album.id, userId } }, body: { role: r } }))) } catch (e) { toast(errMsg(e), 'error') }
  }
  const remove = async (userId: string, name: string) => {
    if (!(await confirm({ title: `Stop sharing with ${name}?`, body: 'They lose access to this album. Photos they added stay in their own library and leave the album.', confirm: 'Remove', danger: true }))) return
    try { done(await ok(api.DELETE('/api/albums/{id}/members/{userId}', { params: { path: { id: album.id, userId } } }))) } catch (e) { toast(errMsg(e), 'error') }
  }
  if (members.isPending || dir.isPending) return <div className="flex justify-center py-8"><Spinner /></div>
  return (
    <div className="space-y-5">
      <div>
        <div className="label">Add people</div>
        {candidates.length === 0 ? <p className="hint">{dir.data?.length ? 'Everyone on this server already has access.' : 'Nobody else has an account yet. Invite family from Administration > Users.'}</p> : (
          <>
            <div className="flex flex-wrap gap-2">
              {candidates.map((u) => {
                const on = pick.includes(u.id)
                return (
                  <button key={u.id} onClick={() => setPick(on ? pick.filter((x) => x !== u.id) : [...pick, u.id])} title={u.email}
                    className={cx('rounded-full border px-3 py-1.5 text-sm transition', on ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300' : 'border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800')}>
                    {u.name || u.email}
                  </button>
                )
              })}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select className="input w-auto" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
                <option value="viewer">Can view</option><option value="contributor">Can add photos</option>
              </select>
              <Button variant="primary" onClick={add} loading={busy} disabled={!pick.length}><UserPlus className="size-4" />Share with {pick.length || ''} {pick.length === 1 ? 'person' : 'people'}</Button>
            </div>
          </>
        )}
      </div>
      <div>
        <div className="label">Has access</div>
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          <li className="flex items-center gap-3 px-3 py-2.5 text-sm"><span className="min-w-0 flex-1 truncate font-medium">{album.ownerName} (you)</span><Badge>Owner</Badge></li>
          {members.data?.map((m) => (
            <li key={m.userId} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{m.name}</span><span className="block truncate text-xs text-zinc-500">{m.email}</span></span>
              <select className="input h-8 w-auto py-0 text-xs" value={m.role} onChange={(e) => change(m.userId, e.target.value as 'viewer' | 'contributor')}>
                <option value="viewer">Can view</option><option value="contributor">Can add photos</option>
              </select>
              <Button size="icon" variant="ghost" aria-label={`Remove ${m.name}`} onClick={() => remove(m.userId, m.name)}><Trash2 className="size-4" /></Button>
            </li>
          ))}
        </ul>
        <p className="hint">"Can add photos" lets them add their own photos and remove the ones they added. Only you can rename or delete the album.</p>
      </div>
    </div>
  )
}

function PublicLinks({ album, assetIds, onDone }: { album?: Album; assetIds?: string[]; onDone?: () => void }) {
  const { info } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const copy = useCopy()
  const links = useQuery({ queryKey: ['shared-links'], queryFn: () => ok(api.GET('/api/shared-links')), enabled: !!album })
  const existing = album ? (links.data ?? []).filter((l) => l.albumId === album.id) : []
  const [created, setCreated] = useState<SharedLink | null>(null)
  const [password, setPassword] = useState('')
  const [usePw, setUsePw] = useState(false)
  const [days, setDays] = useState(0)
  const [allowDownload, setAllowDownload] = useState(true)
  const [showMetadata, setShowMetadata] = useState(false)
  const [busy, setBusy] = useState(false)

  if (info && !info.publicLinksEnabled) return <p className="rounded-xl bg-zinc-100 p-4 text-sm text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">Public links are turned off on this server. An admin can turn them on under Administration &gt; Maps &amp; sharing.</p>

  const create = async () => {
    setBusy(true)
    try {
      const l = await ok(api.POST('/api/shared-links', {
        body: { ...(album ? { albumId: album.id } : { assetIds }), password: usePw && password ? password : undefined, expiresInDays: days || undefined, allowDownload, showMetadata },
      }))
      setCreated(l); setPassword(''); setUsePw(false)
      qc.invalidateQueries({ queryKey: ['shared-links'] }); qc.invalidateQueries({ queryKey: ['albums'] })
      copy(shareLinkUrl(l.path))
      onDone?.()
    } catch (e) { toast(errMsg(e), 'error') }
    setBusy(false)
  }
  const revoke = async (l: SharedLink) => {
    if (!(await confirm({ title: 'Revoke this link?', body: 'Anyone who has it will no longer be able to open it.', confirm: 'Revoke', danger: true }))) return
    try { await ok(api.DELETE('/api/shared-links/{id}', { params: { path: { id: l.id } } })); qc.invalidateQueries({ queryKey: ['shared-links'] }); qc.invalidateQueries({ queryKey: ['albums'] }); if (created?.id === l.id) setCreated(null) } catch (e) { toast(errMsg(e), 'error') }
  }
  const pwShort = usePw && password.length > 0 && password.length < 4

  return (
    <div className="space-y-5">
      {(created ? [created, ...existing.filter((l) => l.id !== created.id)] : existing).map((l) => <LinkRow key={l.id} l={l} onRevoke={() => revoke(l)} fresh={l.id === created?.id} />)}
      {!created && (
        <div className="space-y-1">
          <p className="text-sm text-zinc-600 dark:text-zinc-400">Anyone with the link can view {album ? 'this album' : 'these items'} without an account. {album && 'Photos added to the album later show up too.'}</p>
          <Switch checked={usePw} onChange={setUsePw} label="Require a password" description="Send the password separately, e.g. by text message." />
          {usePw && <Field hint={pwShort ? 'At least 4 characters' : undefined}><Input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Link password" aria-invalid={pwShort} /></Field>}
          <Switch checked={allowDownload} onChange={setAllowDownload} label="Allow downloads" description="Viewers can save the original files." />
          <Switch checked={showMetadata} onChange={setShowMetadata} label="Show file names, camera and place" description="Off by default so locations stay private." />
          <Field label="Link expires">
            <select className="input w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}>{EXPIRY.map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}</select>
          </Field>
          <div className="flex justify-end pt-3">
            <Button variant="primary" onClick={create} loading={busy} disabled={(usePw && password.length < 4) || (!album && !assetIds?.length)}><Link2 className="size-4" />Create link</Button>
          </div>
        </div>
      )}
      {created && <div className="flex justify-end"><Button variant="ghost" onClick={() => setCreated(null)}>Create another link</Button></div>}
    </div>
  )
}

export function LinkRow({ l, onRevoke, fresh, onEdit }: { l: SharedLink; onRevoke: () => void; fresh?: boolean; onEdit?: () => void }) {
  const copy = useCopy()
  const url = shareLinkUrl(l.path)
  return (
    <div className={cx('rounded-xl border p-3', fresh ? 'border-green-400 bg-green-50 dark:border-green-800 dark:bg-green-950/30' : 'border-zinc-200 dark:border-zinc-800')}>
      {fresh && <p className="mb-2 text-sm font-medium text-green-800 dark:text-green-300">Link created and copied to your clipboard</p>}
      <div className="flex gap-2">
        <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button onClick={() => copy(url)} aria-label="Copy link"><Copy className="size-4" /></Button>
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Open link"><ExternalLink className="size-4" /></a>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        {l.expired ? <Badge tone="red">Expired</Badge> : l.expiresAt ? <Badge tone="amber">Expires {new Date(l.expiresAt).toLocaleDateString()}</Badge> : <Badge>Never expires</Badge>}
        {l.hasPassword && <Badge tone="blue"><Lock className="mr-1 inline size-3" />Password</Badge>}
        <Badge>{l.allowDownload ? 'Downloads on' : 'View only'}</Badge>
        <span className="text-zinc-500">{l.viewCount} view{l.viewCount === 1 ? '' : 's'}</span>
        <span className="flex-1" />
        {onEdit && <Button size="sm" variant="ghost" onClick={onEdit}>Edit</Button>}
        <Button size="sm" variant="ghost" className="text-red-600 dark:text-red-400" onClick={onRevoke}>Revoke</Button>
      </div>
    </div>
  )
}
