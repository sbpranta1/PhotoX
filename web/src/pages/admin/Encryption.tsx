import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bug, CheckCircle2, KeyRound, LockKeyhole, Plus, ShieldAlert, Trash2, XCircle } from 'lucide-react'
import { api, ok, type Settings, type VaultKey } from '../../api/client'
import { errMsg, useToast } from '../../lib/toast'
import { dateTime } from '../../lib/format'
import { Badge, Button, confirm, Field, Input, Modal, PageSpinner, Section } from '../../components/ui'
import { RecoveryKeyBox } from '../auth/Vault'
import { useSettings } from './common'

type Action = { kind: 'add' } | { kind: 'change'; slot: VaultKey } | { kind: 'remove'; slot: VaultKey } | { kind: 'recovery' }

export function AdminEncryption() {
  const qc = useQueryClient()
  const toast = useToast()
  const status = useQuery({ queryKey: ['admin', 'security-status'], queryFn: () => ok(api.GET('/api/admin/security')), refetchInterval: 30_000 })
  const slots = useQuery({ queryKey: ['admin', 'vault-slots'], queryFn: () => ok(api.GET('/api/vault/slots')) })
  const [action, setAction] = useState<Action | null>(null)
  const [newKey, setNewKey] = useState<string | null>(null)

  const lockNow = async () => {
    if (!(await confirm({ title: 'Lock the server now?', body: 'Every photo becomes unreadable and everyone is stopped until someone types the passphrase again. Uploads in progress will pause.', confirm: 'Lock now', danger: true }))) return
    try { await ok(api.POST('/api/vault/lock')); qc.invalidateQueries({ queryKey: ['server-info'] }) } catch (e) { toast(errMsg(e), 'error') }
  }

  if (status.isPending || slots.isPending) return <PageSpinner />
  const s = status.data
  const list = slots.data?.slots ?? []
  const passCount = list.filter((k) => k.kind === 'passphrase').length

  return (
    <>
      <Section title="Encryption" description="Every original, thumbnail, video copy and backup is encrypted with AES-256 before it is written to disk. The key only lives in memory after the passphrase is typed, so a stolen drive or a copied database file reveals nothing."
        actions={<Button variant="danger" size="sm" onClick={lockNow}><LockKeyhole className="size-4" />Lock now</Button>}>
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <Check ok={!!s?.filesEncrypted} label={s?.filesEncrypted ? 'All stored files are encrypted' : 'Encrypting files from before v0.5 (see Jobs)'} />
          <Check ok={!!s?.https} label={s?.https ? 'This connection uses HTTPS' : 'This connection is not HTTPS (fine on localhost; use the Cloudflare tunnel from outside)'} warn={!s?.https} />
          <Check ok={!!s?.trustCloudflare} label={s?.trustCloudflare ? 'Trusting Cloudflare for visitor IPs' : 'Not behind the Cloudflare tunnel (TRUST_CLOUDFLARE is off)'} warn />
          <Check ok label={`Listening on ${s?.listen ?? '?'}`} />
        </div>
      </Section>

      <Section title="Unlock keys" description="Any one of these unlocks the server after a restart. Give a family member their own passphrase so you never have to share yours. Changes need a current passphrase or the recovery key."
        actions={<Button size="sm" onClick={() => setAction({ kind: 'add' })}><Plus className="size-4" />Add passphrase</Button>}>
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {list.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 py-3">
              <KeyRound className="size-4 text-zinc-400" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{k.kind === 'recovery' ? 'Recovery key' : k.label}</div>
                <div className="text-xs text-zinc-500">Added {dateTime(k.createdAt)}</div>
              </div>
              <Badge tone={k.kind === 'recovery' ? 'amber' : 'blue'}>{k.kind}</Badge>
              {k.kind === 'passphrase' ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'change', slot: k })}>Change</Button>
                  <Button size="sm" variant="ghost" disabled={passCount <= 1} title={passCount <= 1 ? 'The last passphrase cannot be removed' : undefined} onClick={() => setAction({ kind: 'remove', slot: k })}><Trash2 className="size-4" /></Button>
                </>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'recovery' })}>Make a new one</Button>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <ScanSettings scanner={s?.scanner} />

      {action && <KeyDialog action={action} onClose={() => setAction(null)} onRecovery={(k) => { setAction(null); setNewKey(k) }} />}
      <Modal open={!!newKey} onClose={() => {}} title="New recovery key">
        {newKey && <RecoveryKeyBox recoveryKey={newKey} doneLabel="Done" onDone={() => setNewKey(null)} />}
      </Modal>
    </>
  )
}

function Check({ ok: good, label, warn }: { ok: boolean; label: string; warn?: boolean }) {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/50">
      {good ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : warn ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-500" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-red-500" />}
      <span>{label}</span>
    </div>
  )
}

function KeyDialog({ action, onClose, onRecovery }: { action: Action; onClose: () => void; onRecovery: (key: string) => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [f, setF] = useState({ label: '', passphrase: '', confirm: '', current: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const needsNew = action.kind === 'add' || action.kind === 'change'
  const title = action.kind === 'add' ? 'Add a passphrase' : action.kind === 'change' ? `Change "${action.slot.label}"` : action.kind === 'remove' ? `Remove "${action.slot.label}"` : 'Make a new recovery key'

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (needsNew && f.passphrase !== f.confirm) return setError('The new passphrases do not match')
    setBusy(true); setError(null)
    try {
      const current = f.current
      if (action.kind === 'add') await ok(api.POST('/api/vault/slots', { body: { label: f.label.trim(), passphrase: f.passphrase, current } }))
      else if (action.kind === 'change') await ok(api.POST('/api/vault/slots/{id}/passphrase', { params: { path: { id: action.slot.id } }, body: { passphrase: f.passphrase, current } }))
      else if (action.kind === 'remove') await ok(api.POST('/api/vault/slots/{id}/remove', { params: { path: { id: action.slot.id } }, body: { current } }))
      else { const r = await ok(api.POST('/api/vault/recovery', { body: { current } })); onRecovery(r.recoveryKey) }
      qc.invalidateQueries({ queryKey: ['admin', 'vault-slots'] })
      if (action.kind !== 'recovery') { toast(action.kind === 'add' ? 'Passphrase added' : action.kind === 'change' ? 'Passphrase changed' : 'Passphrase removed'); onClose() }
    } catch (err) { setError(errMsg(err)) } finally { setBusy(false) }
  }

  return (
    <Modal open onClose={onClose} title={title}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={action.kind === 'remove' ? 'danger' : 'primary'} type="submit" form="vault-key-form" loading={busy}>{action.kind === 'remove' ? 'Remove' : action.kind === 'recovery' ? 'Make new key' : 'Save'}</Button></>}>
      <form id="vault-key-form" onSubmit={submit} className="space-y-4">
        {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">{error}</p>}
        {action.kind === 'recovery' && <p className="text-sm text-zinc-600 dark:text-zinc-300">The current recovery key stops working right away. Do this if the old one may have been seen by someone else.</p>}
        {action.kind === 'remove' && <p className="text-sm text-zinc-600 dark:text-zinc-300">Whoever uses this passphrase will no longer be able to unlock the server.</p>}
        {action.kind === 'add' && <Field label="Whose is it?"><Input required maxLength={60} placeholder="e.g. Partner" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>}
        {needsNew && <>
          <Field label="New passphrase" hint="At least 12 characters."><Input type="password" required minLength={12} autoComplete="new-password" value={f.passphrase} onChange={(e) => setF({ ...f, passphrase: e.target.value })} /></Field>
          <Field label="Confirm new passphrase"><Input type="password" required autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        </>}
        <Field label="A current passphrase or the recovery key" hint="Proves the change is wanted, even if someone got hold of an admin session.">
          <Input type="password" required autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} />
        </Field>
      </form>
    </Modal>
  )
}

type Sec = Settings['security']
type Scanner = { configured: boolean; address: string | null; reachable: boolean; version: string | null; error: string | null }

function ScanSettings({ scanner }: { scanner?: Scanner }) {
  const { settings, save } = useSettings()
  const [d, setD] = useState<Sec>()
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (settings && !d) setD(structuredClone(settings.security)) }, [settings, d])
  if (!d || !settings) return null
  const dirty = JSON.stringify(d) !== JSON.stringify(settings.security)
  const set = (p: Partial<Sec>) => setD({ ...d, ...p })
  const MODES: { v: Sec['virusScan']; label: string }[] = [
    { v: 'off', label: 'Off' },
    { v: 'warn', label: 'Scan, keep the file if the scanner is down (log a warning)' },
    { v: 'enforce', label: 'Scan, refuse uploads while the scanner is down (safest)' },
  ]
  return (
    <Section title="Upload checks" description="Every upload is checked by its real content, not its name: only genuine photo and video formats are accepted, so a script or program renamed to .jpg is refused. On top of that, ClamAV (free, open source) can scan each file for known viruses.">
      <div className="mb-4 flex items-center gap-3 rounded-xl bg-zinc-50 p-3 text-sm dark:bg-zinc-800/50">
        <Bug className="size-4 shrink-0 text-zinc-400" />
        {!scanner?.configured ? <span>No virus scanner configured. Set <code>CLAMAV_HOST</code> (the docker-compose file includes a ClamAV service).</span>
          : scanner.reachable ? <span>ClamAV reachable at {scanner.address}: <b>{scanner.version}</b></span>
          : <span className="text-red-600 dark:text-red-400">ClamAV at {scanner.address} is not answering: {scanner.error}</span>}
        {scanner?.configured && <Badge tone={scanner.reachable ? 'green' : 'red'}>{scanner.reachable ? 'online' : 'offline'}</Badge>}
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Virus scanning">
          <select className="input" value={d.virusScan} onChange={(e) => set({ virusScan: e.target.value as Sec['virusScan'] })}>
            {MODES.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}
          </select>
        </Field>
        <Field label="Scan up to (MB of each file)" hint="At most 2000 MB, the most ClamAV accepts (StreamMaxLength in clamd.conf must be at least this). The rest of a longer video is not scanned but is still checked to be a real video.">
          <Input type="number" min={1} max={2000} value={d.scanMaxMB} onChange={(e) => set({ scanMaxMB: Math.min(2000, Math.max(1, Number(e.target.value) || 1)) })} />
        </Field>
        <Field label="Largest photo (megapixels)" hint="Blocks image bombs: tiny files that unpack to billions of pixels. 250 MP fits any phone or camera; raise it for giant panoramas (about 4 bytes of RAM per pixel).">
          <Input type="number" min={10} max={5000} value={d.maxImageMegapixels} onChange={(e) => set({ maxImageMegapixels: Math.min(5000, Math.max(10, Number(e.target.value) || 10)) })} />
        </Field>
      </div>
      {d.virusScan !== 'off' && !scanner?.configured && <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">Scanning is on but no scanner is configured{d.virusScan === 'enforce' ? ', so every upload will be refused' : ''}.</p>}
      {dirty && (
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setD(structuredClone(settings.security))}>Discard</Button>
          <Button variant="primary" loading={busy} onClick={async () => { setBusy(true); await save({ security: d }); setBusy(false) }}>Save</Button>
        </div>
      )}
    </Section>
  )
}
