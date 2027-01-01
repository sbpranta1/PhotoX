import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HeartHandshake, Images, Mail, UserPlus } from 'lucide-react'
import { api, ok, type DuoStatus } from '../api/client'
import { bytes, num } from '../lib/format'
import { errMsg, useToast } from '../lib/toast'
import { PageHeader } from '../components/Layout'
import { Badge, Button, confirm, Empty, Field, PageSpinner, Section, Switch } from '../components/ui'

export const duoKey = ['duo']
/** First name only, for the Photos tab and filter labels. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name

export const useDuo = () => useQuery({ queryKey: duoKey, queryFn: () => ok(api.GET('/api/duo')), staleTime: 30_000 })
const fmtDate = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })

/** "Share everything" or "only photos taken on or after a date". */
function ShareSince({ value, onChange, disabled }: { value: string | null; onChange: (v: string | null) => void; disabled?: boolean }) {
  return (
    <div className="space-y-2 text-sm">
      <label className="flex items-center gap-2"><input type="radio" checked={value === null} disabled={disabled} onChange={() => onChange(null)} />Share all my photos and videos</label>
      <label className="flex flex-wrap items-center gap-2">
        <input type="radio" checked={value !== null} disabled={disabled} onChange={() => onChange(value ?? new Date().toISOString().slice(0, 10))} />Only those taken on or after
        <input type="date" className="input h-9 w-auto" disabled={disabled || value === null} value={value ?? ''} onChange={(e) => e.target.value && onChange(e.target.value)} />
      </label>
      <p className="text-xs text-zinc-500">Archived, trashed and Locked folder items are never shared.</p>
    </div>
  )
}

export function DuoPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useDuo()
  const nav = useNavigate()
  const dir = useQuery({ queryKey: ['users', 'directory'], queryFn: () => ok(api.GET('/api/users/directory')), staleTime: 60_000 })
  const [who, setWho] = useState('')
  const [since, setSince] = useState<string | null>(null)
  const [autoSave, setAutoSave] = useState(false)
  const [busy, setBusy] = useState(false)
  const set = (d: DuoStatus) => { qc.setQueryData(duoKey, d); qc.invalidateQueries({ queryKey: ['timeline'] }) }
  const call = async (fn: () => Promise<unknown>, msg?: string) => {
    setBusy(true)
    try { await fn(); await qc.invalidateQueries({ queryKey: duoKey }); qc.invalidateQueries({ queryKey: ['timeline'] }); qc.invalidateQueries({ queryKey: ['usage'] }); if (msg) toast(msg, 'success') } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const patch = async (body: { shareSince?: string | null; autoSave?: boolean }) => {
    try { set(await ok(api.PATCH('/api/duo', { body }))) } catch (e) { toast(errMsg(e), 'error') }
  }

  if (q.isPending) return <PageSpinner />
  if (q.isError) return <div className="p-8 text-sm text-red-600">{q.error.message}</div>
  const { enabled, duo } = q.data
  const header = <PageHeader title="Duo" sub="Pair your library with one other person, such as your partner. You both see each other's photos in one timeline, and files you both have are stored only once." />
  if (!enabled && !duo) return <div className="pb-16">{header}<Empty icon={<HeartHandshake className="size-10" />} title="Duo is turned off">An administrator can turn it on in Admin, Maps and sharing.</Empty></div>

  if (!duo) {
    const people = dir.data ?? []
    return (
      <div className="pb-16">
        {header}
        <div className="mx-auto max-w-2xl space-y-5 px-4 sm:px-6">
          <Section title="Invite someone" description="They must already have an account on this server. Each person can have one Duo partner.">
            {people.length === 0 && !dir.isPending ? <p className="text-sm text-zinc-500">There is nobody else on this server yet. Ask an administrator to invite them first.</p> : (
              <div className="space-y-4">
                <Field label="Person">
                  <select className="input" value={who} onChange={(e) => setWho(e.target.value)}>
                    <option value="">Choose a person</option>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}
                  </select>
                </Field>
                <Field label="What you share"><ShareSince value={since} onChange={setSince} /></Field>
                <Button variant="primary" disabled={!who} loading={busy} onClick={() => call(() => ok(api.POST('/api/duo/invite', { body: { userId: who, shareSince: since } })), 'Invite sent')}><UserPlus className="size-4" />Send invite</Button>
              </div>
            )}
          </Section>
          <HowItWorks />
        </div>
      </div>
    )
  }

  const p = duo.partner
  if (duo.status === 'pending') {
    return (
      <div className="pb-16">
        {header}
        <div className="mx-auto max-w-2xl space-y-5 px-4 sm:px-6">
          {duo.invitedByMe ? (
            <Section title={`Waiting for ${p.name}`} description={`${p.name} (${p.email}) will see your invite on their Duo page.`} actions={<Badge tone="amber">Pending</Badge>}>
              <Button loading={busy} onClick={() => call(() => ok(api.POST('/api/duo/decline')), 'Invite cancelled')}>Cancel invite</Button>
            </Section>
          ) : (
            <Section title={`${p.name} invited you to a Duo`} description={<><Mail className="mr-1 inline size-4" />{p.email}{duo.partnerShareSince ? `. They share photos taken since ${fmtDate(duo.partnerShareSince)}.` : '. They share all their photos.'}</>}>
              <div className="space-y-4">
                <Field label="What you share back"><ShareSince value={since} onChange={setSince} /></Field>
                <Switch checked={autoSave} onChange={setAutoSave} label={`Automatically keep ${p.name}'s photos in my library`} description="Copies cost no extra space: the file is stored once. You keep them even if the Duo ends." />
                <div className="flex gap-2">
                  <Button variant="primary" loading={busy} onClick={() => call(() => ok(api.POST('/api/duo/accept', { body: { shareSince: since, autoSave } })), 'You are now in a Duo')}><HeartHandshake className="size-4" />Accept</Button>
                  <Button variant="ghost" disabled={busy} onClick={() => call(() => ok(api.POST('/api/duo/decline')), 'Invite declined')}>Decline</Button>
                </div>
              </div>
            </Section>
          )}
          <HowItWorks />
        </div>
      </div>
    )
  }

  const end = async () => {
    if (!(await confirm({ title: `End your Duo with ${p.name}?`, body: `Nothing is deleted. You stop seeing each other's shared photos, but anything either of you saved to your own library stays there.`, confirm: 'End Duo', danger: true }))) return
    call(() => ok(api.DELETE('/api/duo')), 'Duo ended')
  }
  return (
    <div className="pb-16">
      {header}
      <div className="mx-auto max-w-2xl space-y-5 px-4 sm:px-6">
        <Section title={<span className="flex items-center gap-2"><HeartHandshake className="size-5 text-brand-500" />You and {p.name}</span>} actions={<Badge tone="green">Active</Badge>}
          description={`Paired since ${duo.acceptedAt ? new Date(duo.acceptedAt).toLocaleDateString() : 'recently'}.`}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-zinc-50 p-4 dark:bg-zinc-900"><div className="text-2xl font-semibold">{num(duo.sharedWithMe)}</div><div className="text-sm text-zinc-500">items {p.name} shares with you</div></div>
            <div className="rounded-xl bg-zinc-50 p-4 dark:bg-zinc-900"><div className="text-2xl font-semibold">{bytes(duo.savedBytes)}</div><div className="text-sm text-zinc-500">disk space saved by storing shared files once</div></div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => nav('/?who=partner')}><Images className="size-4" />See {p.name}'s photos</Button>
          </div>
          <p className="mt-3 text-sm text-zinc-500">{duo.partnerShareSince ? `${p.name} shares photos taken since ${fmtDate(duo.partnerShareSince)}.` : `${p.name} shares everything.`}</p>
        </Section>
        <Section title="What I share">
          <ShareSince value={duo.myShareSince} onChange={(v) => patch({ shareSince: v })} />
        </Section>
        <Section title="Keep copies">
          <Switch checked={duo.myAutoSave} onChange={(v) => patch({ autoSave: v })} label={`Automatically keep ${p.name}'s photos in my library`}
            description="Saved copies are yours: you can favorite, edit and add them to albums, and they stay if the Duo ends. They use no extra disk space because the file is stored once. You can also save single photos from the viewer." />
        </Section>
        <Section title="End Duo" description="Nothing is deleted. Photos either of you saved stay in your libraries.">
          <Button variant="danger" loading={busy} onClick={end}>End Duo</Button>
        </Section>
      </div>
    </div>
  )
}

function HowItWorks() {
  return (
    <Section title="How Duo works">
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-zinc-600 dark:text-zinc-300">
        <li>Both of you back up from your own phones and accounts as usual.</li>
        <li>Your Photos timeline shows both libraries together. A small badge marks your partner's items, and a filter switches between both, mine and theirs.</li>
        <li>If you both upload the same photo, the server keeps one file. Quotas still count each person's own items.</li>
        <li>Your partner's items are read-only for you. Save one to your library to favorite it, edit it or put it in an album.</li>
        <li>Archived, trashed and Locked folder items are never shared.</li>
      </ul>
    </Section>
  )
}
