import { useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { KeyRound } from 'lucide-react'
import { api, ok } from '../../api/client'
import { useAuth } from '../../lib/auth'
import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, isCancelled, signInWithPasskey, WebAuthnAbortService } from '../../lib/passkeys'
import { errMsg } from '../../lib/toast'
import { Button, Field, Input } from '../../components/ui'
import { Alert, AuthShell, Divider, GoogleButton } from './AuthShell'

export function Login() {
  const { info, user, setUser } = useAuth()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [ticket, setTicket] = useState(params.get('mfaTicket'))
  const [code, setCode] = useState('')
  const [recovery, setRecovery] = useState(false)
  const [error, setError] = useState(params.get('error'))
  const [busy, setBusy] = useState(false)
  const [passkeys] = useState(browserSupportsWebAuthn)
  const [autofill, setAutofill] = useState(false)

  const signedIn = (u: Awaited<ReturnType<typeof signInWithPasskey>>) => { setUser(u); nav(from, { replace: true }) }

  // Conditional UI: the browser offers a passkey from the email field's own autofill menu, so there
  // is no dialog to dismiss for anyone who still types a password. It settles only once a passkey
  // is picked, and is cancelled when this page goes away.
  useEffect(() => {
    if (!passkeys || ticket) return
    let gone = false
    void browserSupportsWebAuthnAutofill().then(async (supported) => {
      if (!supported || gone) return
      setAutofill(true)
      try {
        const u = await signInWithPasskey({ conditional: true, deviceName: deviceName() })
        if (!gone) signedIn(u)
      } catch (e) {
        // A cancelled or unsupported autofill ceremony must stay silent: the button is still there.
        if (!gone && !isCancelled(e)) setAutofill(false)
      }
    })
    return () => { gone = true; WebAuthnAbortService.cancelCeremony() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passkeys, ticket])

  const signInPasskey = async () => {
    setBusy(true); setError(null)
    try { signedIn(await signInWithPasskey({ deviceName: deviceName() })) }
    catch (e) { if (!isCancelled(e)) setError(errMsg(e)) } finally { setBusy(false) }
  }

  if (info?.setupRequired) return <Navigate to="/setup" replace />
  if (user) return <Navigate to={from} replace />

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null)
    try {
      const r = await ok(api.POST('/api/auth/login', { body: { email, password, deviceName: deviceName() } }))
      if (r.mfaRequired) { setTicket(r.mfaTicket!); setCode('') }
      else { setUser(r.user!); nav(from, { replace: true }) }
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  const submitMfa = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null)
    try {
      const r = await ok(api.POST('/api/auth/mfa', { body: { ticket: ticket!, code: code.trim() } }))
      setUser(r.user); nav(from, { replace: true })
    } catch (e) { setError(errMsg(e)); if (/expired/i.test(errMsg(e))) setTicket(null) } finally { setBusy(false) }
  }

  if (ticket) {
    return (
      <AuthShell title="Two-step verification" sub={recovery ? 'Enter one of your saved recovery codes.' : 'Enter the 6-digit code from your authenticator app.'}>
        {error && <Alert>{error}</Alert>}
        <form onSubmit={submitMfa} className="space-y-4">
          <Input autoFocus inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code" placeholder={recovery ? 'xxxxx-xxxxx' : '123456'} value={code}
            onChange={(e) => setCode(e.target.value)} className="text-center text-lg tracking-[0.3em]" maxLength={recovery ? 20 : 6} />
          <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={code.trim().length < 6}>Verify</Button>
        </form>
        <div className="mt-4 flex justify-between text-sm">
          <button className="text-brand-600 hover:underline dark:text-brand-400" onClick={() => { setRecovery((r) => !r); setCode('') }}>{recovery ? 'Use authenticator code' : 'Use a recovery code'}</button>
          <button className="text-zinc-500 hover:underline" onClick={() => { setTicket(null); setError(null) }}>Back</button>
        </div>
      </AuthShell>
    )
  }

  return (
    <AuthShell title="Welcome to PhotoX" sub="Your family's private photo library." consent footer={info && !info.registrationEnabled ? 'Accounts are invite-only. Ask the admin for an invite link.' : undefined}>
      {error && <Alert>{error}</Alert>}
      {passkeys && (
        <>
          <Button className="w-full" onClick={signInPasskey} loading={busy}><KeyRound className="size-4" />Sign in with a passkey</Button>
          {(info?.googleEnabled || (info?.passwordLoginEnabled ?? true)) && <Divider />}
        </>
      )}
      {info?.googleEnabled && (
        <>
          <GoogleButton href="/api/auth/google/start" />
          {info.passwordLoginEnabled && <Divider />}
        </>
      )}
      {(info?.passwordLoginEnabled ?? true) ? (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Email"><Input type="email" autoComplete={autofill ? 'username webauthn' : 'username'} required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Button type="submit" variant="primary" className="w-full" loading={busy}>Sign in</Button>
        </form>
      ) : (
        <details className="mt-4 text-xs text-zinc-500">
          <summary className="cursor-pointer">Administrator password sign-in</summary>
          <form onSubmit={submit} className="mt-3 space-y-3">
            <Input type="email" placeholder="Email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <Input type="password" placeholder="Password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button type="submit" className="w-full" loading={busy}>Sign in</Button>
          </form>
        </details>
      )}
      {info?.registrationEnabled && <p className="mt-5 text-center text-sm text-zinc-500">New here? <a className="text-brand-600 hover:underline dark:text-brand-400" href="/register">Create an account</a></p>}
    </AuthShell>
  )
}

export function deviceName() {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : ''
  return `${browser}${os ? ' on ' + os : ''}`
}
