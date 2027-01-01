import { useDeferredValue, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRightLeft, Copy, KeyRound, Link2, LogOut, MoreHorizontal, Pencil, ShieldOff, Trash2, UserPlus } from 'lucide-react'
import { api, ok, type S } from '../../api/client'
import { useAuth } from '../../lib/auth'
import { ago, bytes, dateTime } from '../../lib/format'
import { errMsg, useToast } from '../../lib/toast'
import { Badge, Button, confirm, Field, Input, Modal, PageSpinner, Section, Switch } from '../../components/ui'

const GB = 1024 ** 3
const quotaToGb = (q: number | null | undefined) => (q ? String(Math.round((q / GB) * 10) / 10) : '')
const gbToQuota = (s: string) => (s.trim() ? Math.round(Number(s) * GB) : null)

export function AdminUsers() {
  const qc = useQueryClient()
  const toast = useToast()
  const { user: me } = useAuth()
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => ok(api.GET('/api/admin/users')) })
  const invites = useQuery({ queryKey: ['admin', 'invites'], queryFn: () => ok(api.GET('/api/admin/invites')) })
  const [adding, setAdding] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [editing, setEditing] = useState<S['AdminUser'] | null>(null)
  const [items, setItems] = useState<S['AdminUser'] | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [secret, setSecret] = useState<{ title: string; value: string; note: string } | null>(null)
  const reload = () => { qc.invalidateQueries({ queryKey: ['admin', 'users'] }); qc.invalidateQueries({ queryKey: ['admin', 'invites'] }) }

  const action = async (u: S['AdminUser'], kind: 'reset-password' | 'reset-mfa' | 'sign-out' | 'delete') => {
    setMenu(null)
    const p = { params: { path: { id: u.id } } }
    try {
      if (kind === 'reset-password') {
        if (!(await confirm({ title: `Reset password for ${u.name}?`, body: 'A temporary password is generated. They must change it at next sign-in, and all their devices are signed out.', confirm: 'Reset password' }))) return
        const r = await ok(api.POST('/api/admin/users/{id}/reset-password', { ...p, body: {} }))
        setSecret({ title: 'Temporary password', value: r.temporaryPassword, note: `Give this to ${u.name}. They will be asked to choose a new password when they sign in.` })
      } else if (kind === 'reset-mfa') {
        if (!(await confirm({ title: `Turn off two-step verification for ${u.name}?`, body: 'Use this when someone lost their phone and recovery codes.', confirm: 'Reset 2-step' }))) return
        await ok(api.POST('/api/admin/users/{id}/reset-mfa', p)); toast('Two-step verification reset')
      } else if (kind === 'sign-out') {
        await ok(api.POST('/api/admin/users/{id}/sign-out', p)); toast(`${u.name} was signed out everywhere`)
      } else {
        if (!(await confirm({ title: `Delete ${u.name}?`, body: <>This permanently deletes the account <b>and all {u.photos + u.videos} of their photos and videos</b> from the server. Consider disabling the account instead.</>, confirm: 'Delete user and photos', danger: true }))) return
        await ok(api.DELETE('/api/admin/users/{id}', p)); toast('User is being deleted in the background')
      }
      reload()
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const revoke = async (id: string) => {
    try { await ok(api.DELETE('/api/admin/invites/{id}', { params: { path: { id } } })); reload() } catch (e) { toast(errMsg(e), 'error') }
  }

  if (users.isPending) return <PageSpinner />
  return (
    <>
      <Section title="Users" description="Accounts are invite-only unless you enable open sign-up under Sign-in & security."
        actions={<><Button onClick={() => setInviting(true)}><Link2 className="size-4" />Invite link</Button><Button variant="primary" onClick={() => setAdding(true)}><UserPlus className="size-4" />Add user</Button></>}>
        <div className="-mx-5 overflow-x-auto">
          <table className="table min-w-[720px]">
            <thead><tr><th className="pl-5">User</th><th>Role</th><th>Library</th><th>Security</th><th>Last sign-in</th><th className="pr-5" /></tr></thead>
            <tbody>
              {users.data?.map((u) => (
                <tr key={u.id}>
                  <td className="pl-5"><div className="font-medium">{u.name} {u.id === me?.id && <span className="text-xs text-zinc-500">(you)</span>}</div><div className="text-xs text-zinc-500">{u.email}</div></td>
                  <td className="space-x-1">{u.isOwner ? <Badge tone="blue">Owner</Badge> : u.role === 'admin' ? <Badge tone="blue">Admin</Badge> : <Badge>User</Badge>}{u.status === 'disabled' && <Badge tone="red">Disabled</Badge>}</td>
                  <td><div>{(u.photos + u.videos).toLocaleString()} items</div><div className="text-xs text-zinc-500">{bytes(u.bytes)}{u.quotaBytes ? ` of ${bytes(u.quotaBytes)}` : ''}</div></td>
                  <td className="space-x-1">{u.mfaEnabled ? <Badge tone="green">2-step</Badge> : <Badge tone="amber">No 2-step</Badge>}{u.googleLinked && <Badge>Google</Badge>}{u.mustChangePassword && <Badge tone="amber">Temp password</Badge>}</td>
                  <td className="text-xs text-zinc-500">{ago(u.lastLoginAt)}</td>
                  <td className="relative pr-5 text-right">
                    <Button size="icon" variant="ghost" aria-label="Actions" onClick={() => setMenu(menu === u.id ? null : u.id)}><MoreHorizontal className="size-5" /></Button>
                    {menu === u.id && (
                      <>
                        <div className="fixed inset-0 z-40" onClick={() => setMenu(null)} />
                        <div className="absolute right-5 z-50 w-56 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 text-left shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
                          <MenuItem icon={Pencil} onClick={() => { setMenu(null); setEditing(u) }}>Edit</MenuItem>
                          {u.photos + u.videos > 0 && <MenuItem icon={ArrowRightLeft} onClick={() => { setMenu(null); setItems(u) }}>Move photos to someone</MenuItem>}
                          <MenuItem icon={KeyRound} onClick={() => action(u, 'reset-password')}>Reset password</MenuItem>
                          {u.mfaEnabled && <MenuItem icon={ShieldOff} onClick={() => action(u, 'reset-mfa')}>Reset 2-step verification</MenuItem>}
                          <MenuItem icon={LogOut} onClick={() => action(u, 'sign-out')}>Sign out everywhere</MenuItem>
                          {!u.isOwner && u.id !== me?.id && <MenuItem icon={Trash2} danger onClick={() => action(u, 'delete')}>Delete user & photos</MenuItem>}
                        </div>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Invite links" description="Send a link to a family member. Locking it to their email is recommended. Each link works once.">
        {invites.data?.length === 0 ? <p className="text-sm text-zinc-500">No invites yet.</p> : (
          <div className="-mx-5 overflow-x-auto">
            <table className="table min-w-[600px]">
              <thead><tr><th className="pl-5">For</th><th>Role</th><th>Status</th><th>Expires</th><th className="pr-5" /></tr></thead>
              <tbody>
                {invites.data?.map((i) => (
                  <tr key={i.id}>
                    <td className="pl-5">{i.email ?? <span className="text-zinc-500">Anyone with the link</span>}{i.usedBy && <div className="text-xs text-zinc-500">used by {i.usedBy}</div>}</td>
                    <td>{i.role}</td>
                    <td><Badge tone={i.status === 'pending' ? 'blue' : i.status === 'used' ? 'green' : 'zinc'}>{i.status}</Badge></td>
                    <td className="text-xs text-zinc-500">{dateTime(i.expiresAt)}</td>
                    <td className="pr-5 text-right">{i.status === 'pending' && <Button size="sm" variant="ghost" onClick={() => revoke(i.id)}>Revoke</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <AddUser open={adding} onClose={() => setAdding(false)} onCreated={(u, pw) => { reload(); if (pw) setSecret({ title: 'Account created', value: pw, note: `Temporary password for ${u.email}. They'll choose their own password on first sign-in.` }) }} />
      <CreateInvite open={inviting} onClose={() => setInviting(false)} onCreated={(url) => { reload(); setSecret({ title: 'Invite link', value: url, note: 'Send this link to the person you are inviting. It works once.' }) }} />
      {editing && <EditUser u={editing} self={editing.id === me?.id} onClose={() => setEditing(null)} onSaved={reload} />}
      {items && <MoveItems from={items} me={me?.id} users={users.data ?? []} onClose={() => setItems(null)} onMoved={reload} />}
      <Modal open={!!secret} onClose={() => setSecret(null)} title={secret?.title} footer={<Button variant="primary" onClick={() => setSecret(null)}>Done</Button>}>
        <p className="text-sm text-zinc-500">{secret?.note}</p>
        <div className="mt-3 flex gap-2"><Input readOnly value={secret?.value ?? ''} className="font-mono text-xs" onFocus={(e) => e.target.select()} /><Button onClick={() => { navigator.clipboard.writeText(secret!.value); toast('Copied') }}><Copy className="size-4" /></Button></div>
      </Modal>
    </>
  )
}

const ITEM_PAGE = 100
const MAX_MOVE = 500
const taken = (s: string) => new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/**
 * Give someone's photos and videos to another person. Only names, dates and sizes are listed:
 * an admin never sees a thumbnail or opens a photo that is not theirs.
 */
function MoveItems({ from, me, users, onClose, onMoved }: { from: S['AdminUser']; me?: string; users: S['AdminUser'][]; onClose: () => void; onMoved: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [q, setQ] = useState('')
  const dq = useDeferredValue(q.trim())
  const [type, setType] = useState<'' | 'image' | 'video'>('')
  const [sort, setSort] = useState<'uploaded' | 'taken'>('uploaded')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<S['TransferResult'] | null>(null)
  const list = useInfiniteQuery({
    queryKey: ['admin', 'items', from.id, dq, type, sort],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => ok(api.GET('/api/admin/users/{id}/items', { params: { path: { id: from.id }, query: { q: dq || undefined, type: type || undefined, sort, cursor: pageParam, limit: ITEM_PAGE } } })),
    getNextPageParam: (last) => last.nextCursor,
  })
  const rows = list.data?.pages.flatMap((p) => p.items) ?? []
  // A new search or filter starts a new pick, so nothing hidden is moved by mistake.
  const [filterKey, setFilterKey] = useState(`${dq}|${type}`)
  if (filterKey !== `${dq}|${type}`) { setFilterKey(`${dq}|${type}`); setPicked(new Set()) }
  const total = list.data?.pages[0]?.total ?? 0
  // Never the admin's own account: that would let them open someone else's photos.
  const targets = users.filter((x) => x.id !== from.id && x.id !== me && x.status !== 'disabled')
  const target = targets.find((x) => x.id === to)
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id))
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggleAll = () => setPicked((p) => { const n = new Set(p); rows.forEach((r) => (allPicked ? n.delete(r.id) : n.add(r.id))); return n })
  const pickedBytes = rows.filter((r) => picked.has(r.id)).reduce((s, r) => s + r.sizeBytes, 0)

  const move = async () => {
    if (!target) return
    const n = picked.size
    if (!(await confirm({ title: `Move ${n} item${n === 1 ? '' : 's'} to ${target.name}?`, body: <>They leave {from.name}'s library and show in {target.name}'s, with their dates, places and favorites. Albums, shared links and face names belong to {from.name} and stay behind. Nothing on disk is copied.</>, confirm: 'Move' }))) return
    setBusy(true)
    try {
      const r = await ok(api.POST('/api/admin/transfer', { body: { assetIds: [...picked], toUserId: target.id } }))
      setResult(r); setPicked(new Set())
      toast(r.moved ? `Moved ${r.moved} item${r.moved === 1 ? '' : 's'} to ${target.name}` : 'Nothing was moved', r.moved ? undefined : 'error')
      qc.invalidateQueries({ queryKey: ['admin', 'items', from.id] })
      onMoved()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  return (
    <Modal open wide onClose={onClose} title={`${from.name}'s photos and videos`}
      footer={<div className="flex w-full flex-wrap items-center gap-2">
        <span className="mr-auto text-sm text-zinc-500">{picked.size ? `${picked.size.toLocaleString()} selected${pickedBytes ? ` · ${bytes(pickedBytes)}` : ''}` : 'Tick the items to move'}</span>
        <select className="input h-9 w-auto py-0" aria-label="Move to" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Move to…</option>
          {targets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <Button variant="primary" disabled={!target || !picked.size || picked.size > MAX_MOVE} loading={busy} onClick={move}><ArrowRightLeft className="size-4" />Move</Button>
      </div>}>
      <p className="text-sm text-zinc-500">Only names, dates and sizes are shown here. You can't preview or open anyone else's photos, or move them into your own account. Items in their Locked folder or Trash are never listed.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Input className="min-w-48 flex-1" placeholder="Search file names" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input w-auto" aria-label="Type" value={type} onChange={(e) => setType(e.target.value as typeof type)}><option value="">Photos and videos</option><option value="image">Photos</option><option value="video">Videos</option></select>
        <select className="input w-auto" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}><option value="uploaded">Newest upload</option><option value="taken">Newest taken</option></select>
      </div>
      {picked.size > MAX_MOVE && <p className="mt-2 text-sm text-amber-600">Up to {MAX_MOVE} items can be moved at a time.</p>}
      {result && (result.skipped.length > 0 ? (
        <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
          <div className="font-medium">{result.moved} moved, {result.skipped.length} skipped</div>
          <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto text-xs text-zinc-600 dark:text-zinc-300">{result.skipped.map((x) => <li key={x.id}><span className="font-mono">{x.filename ?? x.id}</span>: {x.reason}</li>)}</ul>
        </div>
      ) : <p className="mt-3 text-sm text-emerald-600">{result.moved} moved ({bytes(result.bytes)} now counts for them).</p>)}
      <div className="mt-3 max-h-[50vh] overflow-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        {list.isPending ? <PageSpinner /> : list.isError ? <p className="p-4 text-sm text-red-600">{errMsg(list.error)}</p> : !rows.length ? <p className="p-4 text-sm text-zinc-500">{dq || type ? 'Nothing matches.' : 'Nothing to move.'}</p> : (
          <table className="table min-w-[640px]">
            <thead className="sticky top-0 bg-white dark:bg-zinc-900"><tr>
              <th className="w-10 pl-4"><input type="checkbox" aria-label="Select all shown" checked={allPicked} onChange={toggleAll} /></th>
              <th>Name</th><th>Taken</th><th>Size</th><th className="pr-4">Uploaded</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="cursor-pointer" onClick={() => toggle(r.id)}>
                  <td className="pl-4"><input type="checkbox" aria-label={`Select ${r.filename}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} onClick={(e) => e.stopPropagation()} /></td>
                  <td className="max-w-72"><div className="truncate font-medium">{r.filename}</div><div className="space-x-1 text-xs text-zinc-500">{r.type === 'video' ? 'Video' : 'Photo'}{r.isLivePhoto && <Badge>Live</Badge>}{r.isArchived && <Badge>Archived</Badge>}</div></td>
                  <td className="whitespace-nowrap text-xs text-zinc-500">{taken(r.takenAt)}</td>
                  <td className="whitespace-nowrap text-xs text-zinc-500">{bytes(r.sizeBytes)}</td>
                  <td className="whitespace-nowrap pr-4 text-xs text-zinc-500">{dateTime(r.uploadedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-zinc-500">
        <span>{rows.length.toLocaleString()} of {total.toLocaleString()} shown</span>
        {list.hasNextPage && <Button size="sm" variant="ghost" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Show more</Button>}
      </div>
    </Modal>
  )
}

function MenuItem({ icon: I, children, onClick, danger }: { icon: typeof Copy; children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return <button onClick={onClick} className={`flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${danger ? 'text-red-600 dark:text-red-400' : ''}`}><I className="size-4" />{children}</button>
}

function AddUser({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (u: S['User'], pw: string | null) => void }) {
  const toast = useToast()
  const [f, setF] = useState({ name: '', email: '', role: 'user' as 'user' | 'admin', password: '', quota: '', mustChange: true })
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try {
      const r = await ok(api.POST('/api/admin/users', { body: { name: f.name, email: f.email, role: f.role, password: f.password || undefined, quotaBytes: gbToQuota(f.quota), mustChangePassword: f.mustChange } }))
      onCreated(r.user, r.temporaryPassword ?? null); onClose(); setF({ name: '', email: '', role: 'user', password: '', quota: '', mustChange: true })
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Add user">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name"><Input required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email"><Input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Password" hint="Leave empty to generate a temporary one."><Input type="text" minLength={10} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Role"><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as 'user' | 'admin' })}><option value="user">User</option><option value="admin">Admin</option></select></Field>
          <Field label="Storage limit (GB)" hint="Empty = unlimited"><Input type="number" min={0} step="0.1" value={f.quota} onChange={(e) => setF({ ...f, quota: e.target.value })} /></Field>
        </div>
        <Switch checked={f.mustChange} onChange={(v) => setF({ ...f, mustChange: v })} label="Require password change at first sign-in" />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Create</Button></div>
      </form>
    </Modal>
  )
}

function EditUser({ u, self, onClose, onSaved }: { u: S['AdminUser']; self: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ name: u.name, email: u.email, role: u.role, status: u.status, quota: quotaToGb(u.quotaBytes) })
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try {
      await ok(api.PATCH('/api/admin/users/{id}', { params: { path: { id: u.id } }, body: { name: f.name, email: f.email, role: f.role, status: f.status, quotaBytes: gbToQuota(f.quota) } }))
      toast('User updated'); onSaved(); onClose()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const locked = u.isOwner || self
  return (
    <Modal open onClose={onClose} title={`Edit ${u.name}`}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name"><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email"><Input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Role" hint={locked ? 'You cannot demote yourself or the owner.' : undefined}><select className="input" disabled={locked} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as 'user' | 'admin' })}><option value="user">User</option><option value="admin">Admin</option></select></Field>
          <Field label="Storage limit (GB)" hint="Empty = unlimited"><Input type="number" min={0} step="0.1" value={f.quota} onChange={(e) => setF({ ...f, quota: e.target.value })} /></Field>
        </div>
        {!locked && <Switch checked={f.status === 'active'} onChange={(v) => setF({ ...f, status: v ? 'active' : 'disabled' })} label="Account enabled" description="Disabled accounts can't sign in. Their photos are kept." />}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  )
}

function CreateInvite({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (url: string) => void }) {
  const toast = useToast()
  const [f, setF] = useState({ email: '', role: 'user' as 'user' | 'admin', days: 7 })
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try {
      const r = await ok(api.POST('/api/admin/invites', { body: { email: f.email || undefined, role: f.role, expiresInDays: f.days } }))
      onCreated(r.url); onClose(); setF({ email: '', role: 'user', days: 7 })
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Create invite link">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Their email" hint="Recommended: only this address can use the link."><Input type="email" autoFocus value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="mom@example.com" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Role"><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as 'user' | 'admin' })}><option value="user">User</option><option value="admin">Admin</option></select></Field>
          <Field label="Expires after"><select className="input" value={f.days} onChange={(e) => setF({ ...f, days: Number(e.target.value) })}>{[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>)}</select></Field>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Create link</Button></div>
      </form>
    </Modal>
  )
}
