import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Lock, LockOpen, ShieldCheck } from 'lucide-react'
import { api, ApiError, ok, type LockedStatus } from '../api/client'
import { useAuth } from '../lib/auth'
import { errMsg, useToast } from '../lib/toast'
import { PageHeader } from '../components/Layout'
import { Timeline } from '../components/Timeline'
import { Button, Empty, Field, Input, PageSpinner, Section } from '../components/ui'

const PIN_RE = /^\d{4,12}$/
export const lockedKey = ['locked', 'status']

/** Set the PIN the first time, or change it (needs the current PIN or your password). */
export function PinForm({ hasPin, onDone, compact }: { hasPin: boolean; onDone?: () => void; compact?: boolean }) {
  const { user } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const [f, setF] = useState({ pin: '', confirm: '', current: '', password: '' })
  const [busy, setBusy] = useState(false)
  const needPassword = !hasPin && !!user?.hasPassword
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!PIN_RE.test(f.pin)) return toast('Use 4 to 12 digits', 'error')
    if (f.pin !== f.confirm) return toast('The PINs do not match', 'error')
    setBusy(true)
    try {
      await ok(api.POST('/api/locked/pin', { body: { pin: f.pin, currentPin: f.current || undefined, password: f.password || undefined } }))
      setF({ pin: '', confirm: '', current: '', password: '' })
      toast(hasPin ? 'PIN changed. The folder is locked on all devices.' : 'PIN set', 'success')
      qc.invalidateQueries({ queryKey: ['locked'] })
      onDone?.()
    } catch (err) { toast(errMsg(err), 'error') } finally { setBusy(false) }
  }
  const pinInput = (k: 'pin' | 'confirm' | 'current', label: string, auto?: boolean) => (
    <Field label={label}>
      <Input type="password" inputMode="numeric" autoComplete="off" pattern="\d*" maxLength={12} autoFocus={auto} value={f[k]}
        onChange={(e) => setF({ ...f, [k]: e.target.value.replace(/\D/g, '') })} />
    </Field>
  )
  return (
    <form onSubmit={submit} className={compact ? 'grid gap-3 sm:grid-cols-2' : 'space-y-3'}>
      {hasPin && pinInput('current', 'Current PIN')}
      {(needPassword || hasPin) && (
        <Field label={hasPin ? 'Or your account password' : 'Your account password'} hint={hasPin ? 'Use this if you forgot the PIN.' : undefined}>
          <Input type="password" autoComplete="current-password" required={needPassword} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        </Field>
      )}
      {pinInput('pin', hasPin ? 'New PIN (4 to 12 digits)' : 'PIN (4 to 12 digits)', !hasPin && !needPassword)}
      {pinInput('confirm', 'Repeat PIN')}
      <div className={compact ? 'sm:col-span-2' : ''}><Button type="submit" variant="primary" loading={busy}>{hasPin ? 'Change PIN' : 'Set PIN'}</Button></div>
    </form>
  )
}

function Countdown({ until, onEnd }: { until: string; onEnd: () => void }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const left = Math.max(0, new Date(until).getTime() - now)
  useEffect(() => { if (left === 0) onEnd() }, [left === 0]) // eslint-disable-line
  const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000)
  return <span className="tabular-nums">{m}:{String(s).padStart(2, '0')}</span>
}

export function LockedPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: lockedKey, queryFn: () => ok(api.GET('/api/locked/status')), refetchOnWindowFocus: true })
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const st = q.data
  // Closing the folder also drops anything already loaded from it.
  const closeUi = () => { qc.setQueryData<LockedStatus>(lockedKey, (s) => s && { ...s, unlocked: false, unlockedUntil: null, count: null }); qc.removeQueries({ queryKey: ['timeline', 'locked'] }) }
  const unlock = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setErr(null)
    try { const r = await ok(api.POST('/api/locked/unlock', { body: { pin } })); setPin(''); qc.setQueryData(lockedKey, r); qc.invalidateQueries({ queryKey: ['timeline', 'locked'] }) } catch (e2) {
      setPin('')
      setErr(e2 instanceof ApiError && e2.code === 'WRONG_PIN' ? 'Wrong PIN' : errMsg(e2))
    } finally { setBusy(false) }
  }
  const lock = async () => {
    try { await ok(api.POST('/api/locked/lock')); closeUi(); toast('Locked') } catch (e) { toast(errMsg(e), 'error') }
  }
  useEffect(() => () => { qc.removeQueries({ queryKey: ['timeline', 'locked'] }) }, [qc])

  if (q.isPending) return <PageSpinner />
  if (q.isError || !st) return <div className="p-8 text-sm text-red-600">{q.error?.message ?? 'Could not load'}</div>
  const sub = 'Private photos that never show in Photos, albums, search, memories, the map or share links.'

  if (!st.hasPin) {
    return (
      <div className="pb-16">
        <PageHeader title="Locked folder" sub={sub} />
        <div className="mx-auto max-w-md px-4">
          <Section title="Set up your Locked folder" description="Choose a PIN. You will need it every time you open the folder, and it closes again after 10 minutes.">
            <PinForm hasPin={false} />
          </Section>
        </div>
      </div>
    )
  }
  if (!st.unlocked) {
    return (
      <div className="pb-16">
        <PageHeader title="Locked folder" sub={sub} />
        <div className="mx-auto flex max-w-sm flex-col items-center px-4 pt-10 text-center">
          <span className="flex size-16 items-center justify-center rounded-full bg-zinc-100 dark:bg-zinc-900"><Lock className="size-7 text-zinc-500" /></span>
          {st.canUnlock ? (
            <form onSubmit={unlock} className="mt-6 w-full space-y-3">
              <Input type="password" inputMode="numeric" autoComplete="off" autoFocus placeholder="Enter PIN" aria-label="PIN" maxLength={12} value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} className="text-center text-lg tracking-[0.4em]" />
              {err && <p className="text-sm text-red-600">{err}</p>}
              <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={pin.length < 4}><LockOpen className="size-4" />Unlock</Button>
              <p className="text-xs text-zinc-500">Forgot it? Change the PIN in Settings with your account password.</p>
            </form>
          ) : <p className="mt-6 text-sm text-zinc-500">Only a signed-in browser session can open the Locked folder.</p>}
        </div>
      </div>
    )
  }
  return (
    <Timeline view="locked"
      header={<PageHeader title="Locked folder" sub={<>Open on this device. Locks again in <Countdown until={st.unlockedUntil!} onEnd={closeUi} />.</>}>
        <Button onClick={lock}><Lock className="size-4" />Lock now</Button>
      </PageHeader>}
      empty={<Empty icon={<ShieldCheck className="size-10" />} title="Nothing in here yet">Select photos anywhere in your library and choose "Move to Locked folder" (the <Lock className="inline size-4" /> button).</Empty>} />
  )
}
