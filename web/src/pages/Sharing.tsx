import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Images, Link2, Users } from 'lucide-react'
import { api, ok, thumbUrl, type SharedLink } from '../api/client'
import { errMsg, useToast } from '../lib/toast'
import { PageHeader } from '../components/Layout'
import { LinkRow } from '../components/ShareDialog'
import { Badge, Button, Empty, Field, Input, Modal, PageSpinner, Section, Switch, confirm } from '../components/ui'

export function SharingPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const links = useQuery({ queryKey: ['shared-links'], queryFn: () => ok(api.GET('/api/shared-links')) })
  const albums = useQuery({ queryKey: ['albums', 'list', 'all'], queryFn: () => ok(api.GET('/api/albums', { params: { query: { filter: 'all' } } })) })
  const [editing, setEditing] = useState<SharedLink | null>(null)
  const withMe = (albums.data ?? []).filter((a) => a.role !== 'owner')
  const byMe = (albums.data ?? []).filter((a) => a.role === 'owner' && a.memberCount > 0)

  const revoke = async (l: SharedLink) => {
    if (!(await confirm({ title: 'Revoke this link?', body: 'Anyone who has it will no longer be able to open it.', confirm: 'Revoke', danger: true }))) return
    try { await ok(api.DELETE('/api/shared-links/{id}', { params: { path: { id: l.id } } })); qc.invalidateQueries({ queryKey: ['shared-links'] }); qc.invalidateQueries({ queryKey: ['albums'] }); toast('Link revoked') } catch (e) { toast(errMsg(e), 'error') }
  }

  if (links.isPending || albums.isPending) return <PageSpinner />
  const empty = !links.data?.length && !withMe.length && !byMe.length
  return (
    <div className="pb-16">
      <PageHeader title="Sharing" sub="Albums shared between family members, and public links you've sent." />
      {empty ? (
        <Empty icon={<Link2 className="size-10" />} title="Nothing shared yet">Open an album and choose Share, or select photos and press the share button.</Empty>
      ) : (
        <div className="mx-auto max-w-4xl space-y-5 px-4 sm:px-6">
          {withMe.length > 0 && <AlbumList title="Shared with me" items={withMe} />}
          {byMe.length > 0 && <AlbumList title="Albums I share with family" items={byMe} />}
          {!!links.data?.length && (
            <Section title="My public links" description="Anyone with one of these links can view what it points to.">
              <div className="space-y-4">
                {links.data.map((l) => (
                  <div key={l.id} className="flex gap-3">
                    <div className="size-16 shrink-0 overflow-hidden rounded-xl bg-zinc-100 dark:bg-zinc-800">
                      {l.coverAssetId ? <img src={thumbUrl(l.coverAssetId)} alt="" className="size-full object-cover" loading="lazy" /> : <Images className="m-5 size-6 text-zinc-400" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-sm">
                        {l.albumId ? <Link to={`/albums/${l.albumId}`} className="font-medium hover:underline">{l.title || l.albumTitle || 'Album'}</Link> : <span className="font-medium">{l.title || `${l.assetCount} selected item${l.assetCount === 1 ? '' : 's'}`}</span>}
                        <Badge>{l.type === 'album' ? 'Album' : 'Selection'} · {l.assetCount} item{l.assetCount === 1 ? '' : 's'}</Badge>
                        <span className="text-xs text-zinc-500">created {new Date(l.createdAt).toLocaleDateString()}</span>
                      </div>
                      <LinkRow l={l} onRevoke={() => revoke(l)} onEdit={() => setEditing(l)} />
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </div>
      )}
      {editing && <EditLink l={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function AlbumList({ title, items }: { title: string; items: { id: string; title: string; coverAssetId?: string | null; ownerName: string; role: string; assetCount: number; memberCount: number }[] }) {
  return (
    <Section title={<span className="flex items-center gap-2"><Users className="size-4" />{title}</span>}>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
        {items.map((a) => (
          <Link key={a.id} to={`/albums/${a.id}`} className="group">
            <div className="aspect-square overflow-hidden rounded-xl bg-zinc-100 dark:bg-zinc-800">
              {a.coverAssetId ? <img src={thumbUrl(a.coverAssetId)} alt="" loading="lazy" className="size-full object-cover transition group-hover:scale-105" /> : <Images className="m-auto mt-[40%] size-8 text-zinc-400" />}
            </div>
            <div className="mt-1.5 truncate text-sm font-medium">{a.title || 'Untitled album'}</div>
            <div className="text-xs text-zinc-500">{a.role === 'owner' ? `Shared with ${a.memberCount}` : `${a.ownerName} · ${a.role === 'contributor' ? 'can add' : 'view only'}`}</div>
          </Link>
        ))}
      </div>
    </Section>
  )
}

const EXPIRY = [{ v: -1, label: 'Keep as is' }, { v: 0, label: 'Never' }, { v: 1, label: '1 day from now' }, { v: 7, label: '1 week from now' }, { v: 30, label: '30 days from now' }, { v: 90, label: '90 days from now' }, { v: 365, label: '1 year from now' }]

function EditLink({ l, onClose }: { l: SharedLink; onClose: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [title, setTitle] = useState(l.title ?? '')
  const [pw, setPw] = useState<'keep' | 'set' | 'remove'>('keep')
  const [password, setPassword] = useState('')
  const [days, setDays] = useState(-1)
  const [allowDownload, setAllowDownload] = useState(l.allowDownload)
  const [showMetadata, setShowMetadata] = useState(l.showMetadata)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await ok(api.PATCH('/api/shared-links/{id}', {
        params: { path: { id: l.id } },
        body: {
          title: title.trim() || null, allowDownload, showMetadata,
          ...(pw === 'set' ? { password } : pw === 'remove' ? { password: null } : {}),
          ...(days === 0 ? { expiresAt: null } : days > 0 ? { expiresInDays: days } : {}),
        },
      }))
      qc.invalidateQueries({ queryKey: ['shared-links'] }); toast('Link updated'); onClose()
    } catch (e) { toast(errMsg(e), 'error') }
    setBusy(false)
  }
  return (
    <Modal open onClose={onClose} title="Edit link" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} loading={busy} disabled={pw === 'set' && password.length < 4}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="Title shown to viewers" hint={l.albumTitle ? `Leave empty to use the album name ("${l.albumTitle}")` : undefined}><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
        <Field label="Password">
          <select className="input" value={pw} onChange={(e) => setPw(e.target.value as typeof pw)}>
            <option value="keep">{l.hasPassword ? 'Keep current password' : 'No password'}</option>
            <option value="set">{l.hasPassword ? 'Change password' : 'Add a password'}</option>
            {l.hasPassword && <option value="remove">Remove password</option>}
          </select>
        </Field>
        {pw === 'set' && <Input autoFocus value={password} onChange={(e) => setPassword(e.target.value)} placeholder="New password (4+ characters)" autoComplete="off" />}
        <Field label="Expires" hint={l.expiresAt ? `Currently ${l.expired ? 'expired on' : 'expires'} ${new Date(l.expiresAt).toLocaleString()}` : 'Currently never expires'}>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>{EXPIRY.map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}</select>
        </Field>
        <Switch checked={allowDownload} onChange={setAllowDownload} label="Allow downloads" />
        <Switch checked={showMetadata} onChange={setShowMetadata} label="Show file names, camera and place" />
      </div>
    </Modal>
  )
}
