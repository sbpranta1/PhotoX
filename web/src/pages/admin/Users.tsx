import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, KeyRound, Link2, LogOut, MoreHorizontal, Pencil, ShieldOff, Trash2, UserPlus } from 'lucide-react'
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
      <Modal open={!!secret} onClose={() => setSecret(null)} title={secret?.title} footer={<Button variant="primary" onClick={() => setSecret(null)}>Done</Button>}>
        <p className="text-sm text-zinc-500">{secret?.note}</p>
        <div className="mt-3 flex gap-2"><Input readOnly value={secret?.value ?? ''} className="font-mono text-xs" onFocus={(e) => e.target.select()} /><Button onClick={() => { navigator.clipboard.writeText(secret!.value); toast('Copied') }}><Copy className="size-4" /></Button></div>
      </Modal>
    </>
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
