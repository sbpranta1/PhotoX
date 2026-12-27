import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { api, ok } from '../../api/client'
import { useAuth } from '../../lib/auth'
import { errMsg } from '../../lib/toast'
import { Button, Field, Input } from '../../components/ui'
import { Alert, AuthShell } from './AuthShell'

export function Setup() {
  const { info, user, setUser } = useAuth()
  const qc = useQueryClient()
  const nav = useNavigate()
  const [f, setF] = useState({ name: '', email: '', password: '', confirm: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (info && !info.setupRequired) return <Navigate to={user ? '/admin' : '/login'} replace />
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (f.password !== f.confirm) return setError('Passwords do not match')
    setBusy(true); setError(null)
    try {
      const r = await ok(api.POST('/api/auth/setup', { body: { name: f.name, email: f.email, password: f.password } }))
      setUser(r.user)
      await qc.invalidateQueries({ queryKey: ['server-info'] })
      nav('/admin', { replace: true })
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <AuthShell consent title="Welcome to PhotoX" sub="Create the administrator account. This first account owns the server: it manages drives, backups, users and security.">
      {error && <Alert>{error}</Alert>}
      <form onSubmit={submit} className="space-y-4">
        <Field label="Your name"><Input required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email"><Input type="email" required autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Password" hint="At least 10 characters. A short sentence works well."><Input type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Confirm password"><Input type="password" required autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        <Button type="submit" variant="primary" className="w-full" loading={busy}>Create admin account</Button>
      </form>
    </AuthShell>
  )
}
