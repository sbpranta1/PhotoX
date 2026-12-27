import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Download, Fingerprint, KeyRound, Laptop, Moon, Pencil, ShieldCheck, ShieldOff, Sun, Trash2 } from 'lucide-react'
import { api, ok } from '../api/client'
import { useAuth } from '../lib/auth'
import { ago, bytes, dateTime, pct } from '../lib/format'
import { addPasskey, browserSupportsWebAuthn, isCancelled, passkeyReauthTicket, type ReauthProof } from '../lib/passkeys'
import { errMsg, useToast } from '../lib/toast'
import { lockedKey, PinForm } from './Locked'
import { LegalLink } from './auth/AuthShell'
import { PageHeader, useTheme } from '../components/Layout'
import { Badge, Button, confirm, Field, Input, Modal, Progress, Section, Spinner } from '../components/ui'

export function SettingsPage() {
  const { user, info } = useAuth()
  const [params, setParams] = useSearchParams()
  const toast = useToast()
  useEffect(() => {
    if (params.get('linked') === 'google') { toast('Google account linked'); setParams({}, { replace: true }) }
    else if (params.get('error')) { toast(params.get('error')!, 'error'); setParams({}, { replace: true }) }
  }, [params, setParams, toast])
  if (!user) return null
  return (
    <div className="mx-auto max-w-3xl pb-16">
      <PageHeader title="Settings" />
      <div className="space-y-5 px-4 sm:px-6">
        <Profile />
        <PasswordSection />
        <MfaSection />
        <PasskeysSection />
        {(info?.googleEnabled || user.googleLinked) && <GoogleSection />}
        <LockedPinSection />
        <SessionsSection />
        <ApiKeysSection />
        <Appearance />
      </div>
    </div>
  )
}

function Profile() {
  const { user, setUser } = useAuth()
  const toast = useToast()
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => ok(api.GET('/api/users/me/usage')) })
  const [name, setName] = useState(user!.name)
  const [busy, setBusy] = useState(false)
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try { setUser(await ok(api.PATCH('/api/users/me', { body: { name } }))); toast('Profile saved') } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const u = usage.data
  return (
    <Section title="Account" description={<>Signed in as <b>{user!.email}</b>{user!.role === 'admin' && <> · <Badge tone="blue">{user!.isOwner ? 'Owner' : 'Admin'}</Badge></>}</>}>
      <form onSubmit={save} className="flex items-end gap-2">
        <Field label="Display name" className="flex-1"><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /></Field>
        <Button type="submit" loading={busy} disabled={name === user!.name}>Save</Button>
      </form>
      {u && (
        <div className="mt-5">
          <div className="mb-1 flex justify-between text-sm"><span>Storage used</span><span className="text-zinc-500">{bytes(u.bytes)}{u.quotaBytes ? ` of ${bytes(u.quotaBytes)}` : ' (no limit)'}</span></div>
          {u.quotaBytes ? <Progress value={pct(u.bytes, u.quotaBytes)} /> : null}
          <div className="mt-1 text-xs text-zinc-500">{u.photos.toLocaleString()} photos · {u.videos.toLocaleString()} videos</div>
        </div>
      )}
      <nav aria-label="Legal" className="mt-5 flex gap-2 text-xs text-zinc-400">
        <LegalLink to="privacy" className="hover:text-zinc-600 dark:hover:text-zinc-300">Privacy Policy</LegalLink>
        <span aria-hidden>&middot;</span>
        <LegalLink to="terms" className="hover:text-zinc-600 dark:hover:text-zinc-300">Terms of Service</LegalLink>
      </nav>
      <DeleteAccount />
    </Section>
  )
}

/**
 * The way out of PhotoX, where the policy says it is: Settings, Account, Delete account. Proving it is
 * you is the same bar as adding a passkey, and typing DELETE is there so nobody does it by accident.
 */
function DeleteAccount() {
  const { user, setUser } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [proof, setProof] = useState<ReauthProof>({})
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const passkeys = useQuery({ queryKey: ['passkeys'], queryFn: () => ok(api.GET('/api/passkeys')), enabled: open && browserSupportsWebAuthn() })

  if (user!.isOwner) {
    return (
      <p className="mt-5 border-t border-zinc-200 pt-4 text-xs text-zinc-500 dark:border-zinc-800">
        You run this server, so this account cannot be deleted here. Make someone else the owner first, or uninstall the server.
      </p>
    )
  }

  const close = () => { setOpen(false); setProof({}); setTyped('') }
  const run = async (p: ReauthProof) => {
    setBusy(true)
    try {
      await ok(api.POST('/api/users/me/delete', { body: { confirm: 'DELETE', ...p } }))
      close()
      qc.clear()
      setUser(null)
      navigate('/login')
      toast('Your account and everything in it are being deleted')
    } catch (e) { if (!isCancelled(e)) toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const withPasskey = async () => {
    setBusy(true)
    try { await run({ ticket: await passkeyReauthTicket() }) } catch (e) { if (!isCancelled(e)) toast(errMsg(e), 'error'); setBusy(false) }
  }

  return (
    <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-zinc-500">Delete your account and every photo and video you uploaded. This cannot be undone.</p>
        <Button variant="ghost" className="text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10" onClick={() => setOpen(true)}>
          <Trash2 className="size-4" />Delete account
        </Button>
      </div>
      <Modal open={open} onClose={close} title="Delete your account?">
        <form onSubmit={(e) => { e.preventDefault(); run(proof) }} className="space-y-3">
          <p className="text-sm text-zinc-500">
            Everything you uploaded is removed from this server for good: photos, videos, albums and the links you shared.
            Albums other people own keep their photos and simply lose you as a member. There is no undo and no copy kept.
          </p>
          {!user!.hasPassword && !user!.mfaEnabled && (passkeys.data?.length ?? 0) === 0 && (
            <p className="text-sm text-zinc-500">You sign in with Google, so this only works within 10 minutes of signing in. If it is refused, sign out, sign in with Google again and come straight back.</p>
          )}
          {user!.hasPassword && <Field label="Password"><Input autoFocus type="password" autoComplete="current-password" value={proof.password ?? ''} onChange={(e) => setProof({ password: e.target.value })} /></Field>}
          {user!.mfaEnabled && <Field label="Or a code from your authenticator app"><Input inputMode="numeric" maxLength={20} value={proof.code ?? ''} onChange={(e) => setProof({ code: e.target.value })} /></Field>}
          <Field label="Type DELETE to confirm"><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
          <div className="flex justify-end gap-2">
            {(passkeys.data?.length ?? 0) > 0 && <Button type="button" onClick={withPasskey} loading={busy} disabled={typed !== 'DELETE'}>Use a passkey</Button>}
            <Button type="button" variant="ghost" onClick={close}>Keep my account</Button>
            <Button type="submit" variant="danger" loading={busy} disabled={typed !== 'DELETE' || (!proof.password && !proof.code && (user!.hasPassword || user!.mfaEnabled))}>
              Delete everything
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}

export function PasswordSection({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const { user, refresh } = useAuth()
  const toast = useToast()
  const [f, setF] = useState({ current: '', next: '', confirm: '' })
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (f.next !== f.confirm) return toast('New passwords do not match', 'error')
    setBusy(true)
    try {
      await ok(api.POST('/api/users/me/password', { body: { currentPassword: f.current || undefined, newPassword: f.next } }))
      setF({ current: '', next: '', confirm: '' }); toast('Password changed. Other devices were signed out.'); await refresh(); onDone?.()
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Section title={user!.hasPassword ? 'Change password' : 'Set a password'} description={forced ? 'Your administrator requires you to choose a new password before continuing.' : user!.hasPassword ? undefined : 'You sign in with Google. Adding a password gives you a fallback.'}>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
        {user!.hasPassword && <Field label={forced ? 'Temporary password' : 'Current password'}><Input type="password" autoComplete="current-password" required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>}
        <Field label="New password"><Input type="password" autoComplete="new-password" required minLength={10} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
        <Field label="Confirm"><Input type="password" autoComplete="new-password" required value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        <div className="sm:col-span-3"><Button type="submit" variant="primary" loading={busy}>Update password</Button></div>
      </form>
    </Section>
  )
}

export function MfaSection({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const { user, refresh } = useAuth()
  const toast = useToast()
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string; otpauthUri: string } | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<null | 'disable' | 'regen'>(null)

  const start = async () => { setBusy(true); try { setSetup(await ok(api.POST('/api/users/me/mfa/setup'))); setCode('') } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) } }
  const enable = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try { const r = await ok(api.POST('/api/users/me/mfa/enable', { body: { code: code.trim() } })); setCodes(r.recoveryCodes); setSetup(null); await refresh() } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const withCode = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try {
      if (ask === 'disable') { await ok(api.POST('/api/users/me/mfa/disable', { body: { code: code.trim() } })); toast('Two-step verification turned off'); await refresh() }
      else { const r = await ok(api.POST('/api/users/me/mfa/recovery-codes', { body: { code: code.trim() } })); setCodes(r.recoveryCodes) }
      setAsk(null); setCode('')
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const text = codes?.join('\n') ?? ''
  return (
    <Section title="Two-step verification" description={forced ? 'Your administrator requires two-step verification on every account. Set it up to continue.' : 'Protect your account with a code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy, ...).'}
      actions={user!.mfaEnabled ? <Badge tone="green"><ShieldCheck className="size-3.5" />On</Badge> : <Badge><ShieldOff className="size-3.5" />Off</Badge>}>
      {!user!.mfaEnabled && !setup && <Button variant="primary" onClick={start} loading={busy}>Set up authenticator app</Button>}
      {setup && (
        <div className="grid gap-5 sm:grid-cols-[180px_1fr]">
          <div className="rounded-xl bg-white p-2 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
          <form onSubmit={enable} className="space-y-3 text-sm">
            <p>1. Scan this QR code with your authenticator app.</p>
            <p className="text-xs text-zinc-500">Can't scan? Enter this key: <code className="select-all break-all rounded bg-zinc-100 px-1.5 py-0.5 dark:bg-zinc-800">{setup.secret}</code></p>
            <p>2. Enter the 6-digit code it shows.</p>
            <div className="flex gap-2">
              <Input autoFocus inputMode="numeric" maxLength={6} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} className="max-w-40 tracking-widest" />
              <Button type="submit" variant="primary" loading={busy} disabled={code.trim().length !== 6}>Turn on</Button>
              <Button type="button" variant="ghost" onClick={() => setSetup(null)}>Cancel</Button>
            </div>
          </form>
        </div>
      )}
      {user!.mfaEnabled && !forced && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { setAsk('regen'); setCode('') }}>New recovery codes</Button>
          <Button variant="ghost" className="text-red-600 dark:text-red-400" onClick={() => { setAsk('disable'); setCode('') }}>Turn off</Button>
        </div>
      )}
      <Modal open={!!ask} onClose={() => setAsk(null)} title={ask === 'disable' ? 'Turn off two-step verification' : 'Generate new recovery codes'}>
        <form onSubmit={withCode} className="space-y-3">
          <p className="text-sm text-zinc-500">Enter a code from your authenticator app to confirm.</p>
          <Input autoFocus inputMode="numeric" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setAsk(null)}>Cancel</Button><Button type="submit" variant={ask === 'disable' ? 'danger' : 'primary'} loading={busy}>Confirm</Button></div>
        </form>
      </Modal>
      <Modal open={!!codes} onClose={() => { setCodes(null); onDone?.() }} title="Save your recovery codes"
        footer={<Button variant="primary" onClick={() => { setCodes(null); onDone?.() }}>I saved them</Button>}>
        <p className="text-sm text-zinc-500">Each code works once if you lose your phone. Store them somewhere safe, like a password manager. They won't be shown again.</p>
        <div className="my-4 grid grid-cols-2 gap-2 rounded-xl bg-zinc-100 p-4 font-mono text-sm dark:bg-zinc-800">{codes?.map((c) => <span key={c}>{c}</span>)}</div>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => { navigator.clipboard.writeText(text); toast('Copied') }}><Copy className="size-4" />Copy</Button>
          <Button size="sm" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' })); a.download = 'photox-recovery-codes.txt'; a.click() }}><Download className="size-4" />Download</Button>
        </div>
      </Modal>
    </Section>
  )
}

/**
 * Passkeys: the device unlock (Windows Hello, Touch ID, a phone, a security key) signs in instead
 * of a password, and the server counts it as both factors.
 */
function PasskeysSection() {
  const { user } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const supported = browserSupportsWebAuthn()
  const q = useQuery({ queryKey: ['passkeys'], queryFn: () => ok(api.GET('/api/passkeys')), enabled: supported })
  const [ask, setAsk] = useState(false)
  const [proof, setProof] = useState<ReauthProof>({})
  const [busy, setBusy] = useState(false)
  const [rename, setRename] = useState<{ id: string; deviceName: string } | null>(null)

  const list = q.data ?? []
  // What the server will accept as proof that it is really you (see /passkeys/register/options).
  const needsProof = !!user!.hasPassword || user!.mfaEnabled || list.length > 0

  const add = async (p: ReauthProof) => {
    setBusy(true)
    try {
      const k = await addPasskey(p)
      setAsk(false); setProof({})
      qc.invalidateQueries({ queryKey: ['passkeys'] })
      toast(`Passkey "${k.deviceName}" added`)
    } catch (e) { if (!isCancelled(e)) toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const start = () => { setProof({}); needsProof ? setAsk(true) : add({}) }
  const withExistingPasskey = async () => {
    setBusy(true)
    try { await add({ ticket: await passkeyReauthTicket() }) } catch (e) { if (!isCancelled(e)) toast(errMsg(e), 'error'); setBusy(false) }
  }
  const saveName = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await ok(api.PATCH('/api/passkeys/{id}', { params: { path: { id: rename!.id } }, body: { deviceName: rename!.deviceName } }))
      setRename(null); qc.invalidateQueries({ queryKey: ['passkeys'] })
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const del = async (id: string, name: string) => {
    if (!(await confirm({ title: `Remove "${name}"?`, body: 'That device can no longer sign in with its passkey. You can add it again later.', confirm: 'Remove', danger: true }))) return
    try { await ok(api.DELETE('/api/passkeys/{id}', { params: { path: { id } } })); qc.invalidateQueries({ queryKey: ['passkeys'] }); toast('Passkey removed') } catch (e) { toast(errMsg(e), 'error') }
  }

  return (
    <Section title="Passkeys" description="Sign in with your fingerprint, face or device PIN instead of a password. A passkey counts as both steps, so no code is asked for afterwards."
      actions={list.length ? <Badge tone="green">{list.length} saved</Badge> : undefined}>
      {!supported ? (
        <p className="text-sm text-zinc-500">This browser does not support passkeys. Try a recent Chrome, Edge, Safari or Firefox.</p>
      ) : (
        <>
          <ul className="divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
            {list.map((k) => (
              <li key={k.id} className="flex items-center gap-3 py-2.5">
                <Fingerprint className="size-5 shrink-0 text-zinc-400" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{k.deviceName} {k.backedUp && <Badge>Synced</Badge>}</div>
                  <div className="text-xs text-zinc-500">added {dateTime(k.createdAt)} · {k.lastUsedAt ? `last used ${ago(k.lastUsedAt)}` : 'never used'}</div>
                </div>
                <Button size="icon" variant="ghost" aria-label="Rename passkey" onClick={() => setRename({ id: k.id, deviceName: k.deviceName })}><Pencil className="size-4" /></Button>
                <Button size="icon" variant="ghost" aria-label="Remove passkey" onClick={() => del(k.id, k.deviceName)}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
          <div className={list.length ? 'mt-3' : ''}><Button variant="primary" onClick={start} loading={busy && !ask}><Fingerprint className="size-4" />Add a passkey</Button></div>
        </>
      )}
      <Modal open={ask} onClose={() => setAsk(false)} title="Confirm it is you">
        <form onSubmit={(e) => { e.preventDefault(); add(proof) }} className="space-y-3">
          <p className="text-sm text-zinc-500">Adding a passkey creates a new way into your account, so confirm it is really you.</p>
          {user!.hasPassword && <Field label="Password"><Input autoFocus type="password" autoComplete="current-password" value={proof.password ?? ''} onChange={(e) => setProof({ password: e.target.value })} /></Field>}
          {user!.mfaEnabled && <Field label="Or a code from your authenticator app"><Input inputMode="numeric" maxLength={20} value={proof.code ?? ''} onChange={(e) => setProof({ code: e.target.value })} /></Field>}
          <div className="flex justify-end gap-2">
            {list.length > 0 && <Button type="button" onClick={withExistingPasskey} loading={busy}>Use an existing passkey</Button>}
            <Button type="button" variant="ghost" onClick={() => setAsk(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!proof.password && !proof.code}>Continue</Button>
          </div>
        </form>
      </Modal>
      <Modal open={!!rename} onClose={() => setRename(null)} title="Rename passkey">
        <form onSubmit={saveName} className="space-y-3">
          <Input autoFocus maxLength={60} value={rename?.deviceName ?? ''} onChange={(e) => setRename((r) => (r ? { ...r, deviceName: e.target.value } : r))} />
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setRename(null)}>Cancel</Button><Button type="submit" variant="primary" disabled={!rename?.deviceName.trim()}>Save</Button></div>
        </form>
      </Modal>
    </Section>
  )
}

function GoogleSection() {
  const { user, refresh } = useAuth()
  const toast = useToast()
  const unlink = async () => {
    if (!(await confirm({ title: 'Unlink Google?', body: 'You will need your password to sign in afterwards.', confirm: 'Unlink' }))) return
    try { await ok(api.POST('/api/users/me/google/unlink')); toast('Google unlinked'); refresh() } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <Section title="Google sign-in" description="Link your Google account to sign in with one click." actions={user!.googleLinked ? <Badge tone="green">Linked</Badge> : undefined}>
      {user!.googleLinked ? <Button onClick={unlink}>Unlink Google</Button> : <a href="/api/auth/google/start?link=1"><Button>Link Google account</Button></a>}
    </Section>
  )
}

function LockedPinSection() {
  const q = useQuery({ queryKey: lockedKey, queryFn: () => ok(api.GET('/api/locked/status')) })
  if (!q.data) return null
  return (
    <Section title="Locked folder PIN" description={q.data.hasPin ? 'Changing the PIN locks the folder on every device. Forgot it? Enter your account password instead of the current PIN.' : 'Set a PIN to start using the Locked folder for private photos.'}>
      <PinForm hasPin={q.data.hasPin} compact />
    </Section>
  )
}

function SessionsSection() {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => ok(api.GET('/api/users/me/sessions')) })
  const revoke = async (id: string) => {
    try { await ok(api.DELETE('/api/users/me/sessions/{id}', { params: { path: { id } } })); qc.invalidateQueries({ queryKey: ['sessions'] }); toast('Signed out that device') } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <Section title="Where you're signed in" description="Sign out any device you don't recognise.">
      {q.isPending ? <Spinner /> : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {q.data?.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-3">
              <Laptop className="size-5 shrink-0 text-zinc-400" />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-medium">{s.deviceName ?? 'Unknown device'} {s.current && <Badge tone="green">This device</Badge>}</div>
                <div className="text-xs text-zinc-500">{s.ip ?? 'unknown IP'} · active {ago(s.lastSeenAt)} · signed in {dateTime(s.createdAt)}</div>
              </div>
              {!s.current && <Button size="sm" variant="ghost" onClick={() => revoke(s.id)}>Sign out</Button>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function ApiKeysSection() {
  const { user } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['api-keys'], queryFn: () => ok(api.GET('/api/users/me/api-keys')) })
  const [name, setName] = useState('')
  const [created, setCreated] = useState<string | null>(null)
  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    try { const r = await ok(api.POST('/api/users/me/api-keys', { body: { name } })); setCreated(r.key); setName(''); qc.invalidateQueries({ queryKey: ['api-keys'] }) } catch (e) { toast(errMsg(e), 'error') }
  }
  const del = async (id: string) => {
    if (!(await confirm({ title: 'Delete this API key?', body: 'Anything using it will stop working.', confirm: 'Delete', danger: true }))) return
    try { await ok(api.DELETE('/api/users/me/api-keys/{id}', { params: { path: { id } } })); qc.invalidateQueries({ queryKey: ['api-keys'] }) } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <Section title="API keys" description={<>For scripts and tools (e.g. a phone backup app or a NAS import job). Send as <code className="text-xs">Authorization: Bearer pxk_…</code>.{user!.role === 'admin' && <> Full API reference at <a className="text-brand-600 hover:underline dark:text-brand-400" href="/api/docs" target="_blank">/api/docs</a>.</>}</>}>
      <form onSubmit={create} className="mb-3 flex gap-2">
        <Input placeholder="Key name, e.g. NAS import" value={name} onChange={(e) => setName(e.target.value)} required />
        <Button type="submit"><KeyRound className="size-4" />Create</Button>
      </form>
      <ul className="divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
        {q.data?.map((k) => (
          <li key={k.id} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1"><div className="font-medium">{k.name}</div><div className="text-xs text-zinc-500"><code>{k.prefix}…</code> · last used {ago(k.lastUsedAt)}</div></div>
            <Button size="icon" variant="ghost" aria-label="Delete key" onClick={() => del(k.id)}><Trash2 className="size-4" /></Button>
          </li>
        ))}
      </ul>
      <Modal open={!!created} onClose={() => setCreated(null)} title="API key created" footer={<Button variant="primary" onClick={() => setCreated(null)}>Done</Button>}>
        <p className="text-sm text-zinc-500">Copy it now. It won't be shown again.</p>
        <div className="mt-3 flex gap-2"><Input readOnly value={created ?? ''} className="font-mono text-xs" onFocus={(e) => e.target.select()} /><Button onClick={() => { navigator.clipboard.writeText(created!); toast('Copied') }}><Copy className="size-4" /></Button></div>
      </Modal>
    </Section>
  )
}

function Appearance() {
  const t = useTheme()
  return (
    <Section title="Appearance">
      <Button onClick={t.toggle}>{t.dark ? <Sun className="size-4" /> : <Moon className="size-4" />}Switch to {t.dark ? 'light' : 'dark'} mode</Button>
    </Section>
  )
}
