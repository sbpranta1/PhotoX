import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Download, KeyRound, LockKeyhole, ShieldCheck } from 'lucide-react'
import { api, ApiError, ok } from '../../api/client'
import { useAuth } from '../../lib/auth'
import { errMsg } from '../../lib/toast'
import { Button, Field, Input, PageSpinner } from '../../components/ui'
import { Alert, AuthShell } from './AuthShell'

/**
 * Everything is encrypted with a key that only exists in memory after someone types the passphrase.
 * Until then (first start, or after every restart) the whole app is this page.
 */
export function VaultGate({ children }: { children: ReactNode }) {
  const { info } = useAuth()
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null)
  if (recoveryKey) return <RecoveryKeyScreen recoveryKey={recoveryKey} onDone={() => setRecoveryKey(null)} />
  if (!info || info.vaultState === 'unlocked') return <>{children}</>
  if (info.vaultState === 'uninitialized') return <VaultSetup onCreated={setRecoveryKey} />
  return <VaultUnlock />
}

function useVaultStatus() {
  return useQuery({ queryKey: ['vault-status'], queryFn: () => ok(api.GET('/api/vault/status')), staleTime: 0 })
}

/** Seconds left before another unlock attempt is allowed. */
function useCountdown(initial: number) {
  const [until, setUntil] = useState(() => Date.now() + initial * 1000)
  const [, tick] = useState(0)
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
  useEffect(() => { if (left > 0) { const t = setTimeout(() => tick((n) => n + 1), 1000); return () => clearTimeout(t) } }, [left, until])
  return { left, set: (sec: number) => setUntil(Date.now() + sec * 1000) }
}

function VaultUnlock() {
  const qc = useQueryClient()
  const st = useVaultStatus()
  const [secret, setSecret] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const wait = useCountdown(0)
  useEffect(() => { if (st.data?.retryAfter) wait.set(st.data.retryAfter) }, [st.data?.retryAfter]) // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      await ok(api.POST('/api/vault/unlock', { body: { secret: secret.trim() } }))
      setSecret('')
      await qc.invalidateQueries()
    } catch (err) {
      const after = err instanceof ApiError ? Number((err.details as { retryAfter?: number } | undefined)?.retryAfter ?? 0) : 0
      if (after > 0) wait.set(after)
      setError(err instanceof ApiError && err.code === 'WRONG_PASSPHRASE' ? 'That is not the passphrase or the recovery key.' : errMsg(err))
    } finally { setBusy(false) }
  }

  return (
    <AuthShell title="PhotoX is locked" sub="The server was restarted or locked, so its photos are encrypted and unreadable until someone with the passphrase unlocks it. Signing in comes after.">
      {error && <Alert>{error}</Alert>}
      {wait.left > 0 && <Alert tone="amber">Too many wrong tries. You can try again in {wait.left} s.</Alert>}
      <form onSubmit={submit} className="space-y-4">
        <Field label="Passphrase or recovery key">
          <Input type="password" required autoFocus autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} spellCheck={false} />
        </Field>
        <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={wait.left > 0 || !secret}>
          <LockKeyhole className="size-4" />Unlock
        </Button>
      </form>
      <p className="mt-4 text-xs text-zinc-500">Unlocking takes a second or two on purpose: it makes guessing the passphrase slow.</p>
    </AuthShell>
  )
}

function VaultSetup({ onCreated }: { onCreated: (key: string) => void }) {
  const qc = useQueryClient()
  const st = useVaultStatus()
  const min = st.data?.minPassphrase ?? 12
  const [f, setF] = useState({ passphrase: '', confirm: '', setupCode: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (st.isPending) return <PageSpinner />

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (f.passphrase !== f.confirm) return setError('The passphrases do not match')
    if (f.passphrase.length < min) return setError(`Use at least ${min} characters`)
    setBusy(true); setError(null)
    try {
      const r = await ok(api.POST('/api/vault/setup', { body: { passphrase: f.passphrase, setupCode: f.setupCode.trim() } }))
      onCreated(r.recoveryKey)
      qc.invalidateQueries({ queryKey: ['server-info'] })
    } catch (err) { setError(errMsg(err)) } finally { setBusy(false) }
  }

  return (
    <AuthShell title="Protect your photos" sub="Choose the passphrase that encrypts everything PhotoX stores. You type it once each time the server starts. Without it the files on disk are unreadable, even to someone who steals the computer.">
      {error && <Alert>{error}</Alert>}
      <form onSubmit={submit} className="space-y-4">
        <Field label="Setup code" hint="Printed in the server console when it starts (docker compose logs photox). It proves you are the owner.">
          <Input required autoFocus autoComplete="off" spellCheck={false} value={f.setupCode} onChange={(e) => setF({ ...f, setupCode: e.target.value })} />
        </Field>
        <Field label="Passphrase" hint={`At least ${min} characters. Four or five random words work well. This is not your sign-in password.`}>
          <Input type="password" required minLength={min} autoComplete="new-password" value={f.passphrase} onChange={(e) => setF({ ...f, passphrase: e.target.value })} />
        </Field>
        <Field label="Confirm passphrase">
          <Input type="password" required autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
        </Field>
        <Button type="submit" variant="primary" className="w-full" loading={busy}><ShieldCheck className="size-4" />Encrypt my library</Button>
      </form>
    </AuthShell>
  )
}

export function RecoveryKeyScreen({ recoveryKey, onDone }: { recoveryKey: string; onDone: () => void }) {
  return (
    <AuthShell title="Save your recovery key" sub="If the passphrase is ever forgotten, this key is the only other way to unlock PhotoX. Nobody, including the PhotoX developers, can recover your photos without one of them.">
      <RecoveryKeyBox recoveryKey={recoveryKey} onDone={onDone} doneLabel="Continue" />
    </AuthShell>
  )
}

/** Shows a fresh recovery key once, with copy/download, and makes the person confirm they kept it. */
export function RecoveryKeyBox({ recoveryKey, onDone, doneLabel }: { recoveryKey: string; onDone: () => void; doneLabel: string }) {
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  const download = () => {
    const text = `PhotoX recovery key\n\n${recoveryKey}\n\nCreated ${new Date().toLocaleString()}.\nKeep this somewhere safe and NOT on the PhotoX server (print it, or store it in a password manager).\n`
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    a.download = 'photox-recovery-key.txt'; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-500/40 dark:bg-amber-500/10">
        <KeyRound className="mt-0.5 size-5 shrink-0 text-amber-600" />
        <code className="select-all break-all font-mono text-sm leading-6 tracking-wide" data-testid="recovery-key">{recoveryKey}</code>
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => { navigator.clipboard.writeText(recoveryKey).then(() => setCopied(true)) }}><Copy className="size-4" />{copied ? 'Copied' : 'Copy'}</Button>
        <Button size="sm" onClick={download}><Download className="size-4" />Download .txt</Button>
      </div>
      <p className="text-xs text-zinc-500">It is shown only now. Losing both the passphrase and this key means the photos are gone for good.</p>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I saved the recovery key somewhere safe, away from this server.
      </label>
      <Button variant="primary" className="w-full" disabled={!saved} onClick={onDone}>{doneLabel}</Button>
    </div>
  )
}
