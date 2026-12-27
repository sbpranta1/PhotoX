import { useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { api, ok } from '../../api/client'
import { useAuth } from '../../lib/auth'
import { errMsg } from '../../lib/toast'
import { Button, Field, Input, PageSpinner } from '../../components/ui'
import { Alert, AuthShell, Divider, GoogleButton } from './AuthShell'

/** /invite/:token (invite link) or /register (open sign-up, only when the admin enabled it). */
export function Register() {
  const { token } = useParams()
  const { info, user, setUser } = useAuth()
  const nav = useNavigate()
  const invite = useQuery({ queryKey: ['invite', token], queryFn: () => ok(api.GET('/api/auth/invites/{token}', { params: { path: { token: token! } } })), enabled: !!token, retry: false })
  const [f, setF] = useState({ name: '', email: '', password: '', confirm: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (user) return <Navigate to="/" replace />
  if (token && invite.isPending) return <PageSpinner />
  const inv = invite.data
  if (token && (!inv || !inv.valid)) {
    return <AuthShell title="Invite not valid" sub="This invite link has expired or was already used. Ask the admin for a new one."><a href="/login" className="text-sm text-brand-600 hover:underline">Go to sign in</a></AuthShell>
  }
  if (!token && info && !info.registrationEnabled) return <Navigate to="/login" replace />
  const lockedEmail = inv?.email ?? null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (f.password !== f.confirm) return setError('Passwords do not match')
    setBusy(true); setError(null)
    try {
      const r = await ok(api.POST('/api/auth/register', { body: { name: f.name, email: lockedEmail ?? f.email, password: f.password, inviteToken: token } }))
      setUser(r.user); nav('/', { replace: true })
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <AuthShell consent title={token ? "You're invited" : 'Create your account'} sub={token ? `Join ${info?.name ?? 'PhotoX'} and keep your photos in the family library.` : undefined}>
      {error && <Alert>{error}</Alert>}
      {info?.googleEnabled && (
        <>
          <GoogleButton href={`/api/auth/google/start${token ? `?invite=${encodeURIComponent(token)}` : ''}`} label="Sign up with Google" />
          {info.passwordLoginEnabled && <Divider />}
        </>
      )}
      {info?.passwordLoginEnabled !== false && (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Your name"><Input required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Email" hint={lockedEmail ? 'This invite is for this email address.' : undefined}>
            <Input type="email" required autoComplete="username" value={lockedEmail ?? f.email} disabled={!!lockedEmail} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </Field>
          <Field label="Password" hint="At least 10 characters."><Input type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label="Confirm password"><Input type="password" required autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
          <Button type="submit" variant="primary" className="w-full" loading={busy}>Create account</Button>
        </form>
      )}
      {inv?.expiresAt && <p className="mt-4 text-center text-xs text-zinc-500">Invite expires {new Date(inv.expiresAt).toLocaleDateString()}</p>}
    </AuthShell>
  )
}
