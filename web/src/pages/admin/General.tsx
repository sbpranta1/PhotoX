import { useEffect, useState } from 'react'
import { useAuth } from '../../lib/auth'
import { Button, Field, Input, PageSpinner, Section, Switch } from '../../components/ui'
import { useSettings } from './common'

const GB = 1024 ** 3

export function AdminGeneral() {
  const { settings, save } = useSettings()
  const { info } = useAuth()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [trash, setTrash] = useState(30)
  const [quota, setQuota] = useState('')
  const [quotaText0, setQuotaText0] = useState('')
  const [importFolder, setImportFolder] = useState(false)
  const [importPath, setImportPath] = useState('')
  const [operator, setOperator] = useState('')
  const [contact, setContact] = useState('')
  const [busy, setBusy] = useState(false)

  const reset = () => {
    if (!settings) return
    setName(settings.server.name); setUrl(settings.server.externalUrl); setTrash(settings.library.trashRetentionDays)
    const q = settings.registration.defaultQuotaBytes ? String(Math.round((settings.registration.defaultQuotaBytes / GB) * 10) / 10) : ''
    setQuota(q); setQuotaText0(q)
    setImportFolder(settings.import.folderEnabled); setImportPath(settings.import.folderPath)
    setOperator(settings.legal.operatorName); setContact(settings.legal.contactEmail)
  }
  useEffect(reset, [settings])
  if (!settings) return <PageSpinner />

  // Keep the exact stored byte value unless the admin actually edited the field.
  const quotaBytes = quota === quotaText0 ? settings.registration.defaultQuotaBytes : quota.trim() ? Math.round(Number(quota) * GB) : null
  const urlError = url && !/^https?:\/\/[^/\s]+/.test(url) ? 'Must start with http:// or https://' : null
  const contactError = contact.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.trim()) ? 'Enter an email address, or leave empty' : null
  const quotaError = quota.trim() && !(Number(quota) > 0) ? 'Enter a positive number, or leave empty for unlimited' : null
  const dirty = name !== settings.server.name || url !== settings.server.externalUrl || trash !== settings.library.trashRetentionDays || quotaBytes !== settings.registration.defaultQuotaBytes
    || importFolder !== settings.import.folderEnabled || importPath !== settings.import.folderPath
    || operator !== settings.legal.operatorName || contact !== settings.legal.contactEmail

  const doSave = async () => {
    setBusy(true)
    await save({ server: { name: name.trim() || 'PhotoX', externalUrl: url.trim().replace(/\/$/, '') }, library: { trashRetentionDays: trash }, registration: { defaultQuotaBytes: quotaBytes }, legal: { operatorName: operator.trim(), contactEmail: contact.trim().toLowerCase() }, import: { folderEnabled: importFolder, folderPath: importPath.trim() } })
    setBusy(false)
  }

  return (
    <>
      <Section title="Server" description={info?.version ? `PhotoX ${info.version}` : undefined}>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Server name" hint="Shown to signed-in people: in the app, browser tabs and emails. The sign-in page always says PhotoX, so strangers learn nothing about this server."><Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Public URL" hint={urlError ?? 'The address family members use, e.g. https://photos.example.com. Used for invite links and Google sign-in.'}>
            <Input value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder={window.location.origin} spellCheck={false} aria-invalid={!!urlError} />
          </Field>
        </div>
      </Section>

      <Section title="Library">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Keep deleted items in trash for (days)" hint="After this, items are deleted permanently from disk. Your backups keep older copies according to their retention policy.">
            <Input type="number" min={1} max={365} value={trash} onChange={(e) => setTrash(Math.min(365, Math.max(1, Number(e.target.value) || 1)))} />
          </Field>
          <Field label="Default storage quota for new users (GB)" hint={quotaError ?? 'Leave empty for unlimited. You can change any user\'s quota on the Users tab.'}>
            <Input type="number" min={0} step="any" value={quota} onChange={(e) => setQuota(e.target.value)} placeholder="Unlimited" />
          </Field>
        </div>
      </Section>

      <Section title="Importing old libraries" description="Google Takeout and iCloud exports are normally dropped into the browser. This lets people import parts that are already on the server instead.">
        <Switch checked={importFolder} onChange={setImportFolder} label="Import from a folder on the server"
          description="Each person imports from their own subfolder, named after their user id. The folder is only ever read, never written to or emptied." />
        {importFolder && (
          <div className="mt-4">
            <Field label="Folder on the server" hint="Leave empty for the default, &lt;data dir&gt;/import. In Docker, mount a host folder here (see the commented import volume in docker-compose.yml).">
              <Input value={importPath} onChange={(e) => setImportPath(e.target.value)} placeholder="/data/import" spellCheck={false} />
            </Field>
          </div>
        )}
      </Section>

      <Section title="Privacy Policy and Terms" description="Shown publicly at /privacy and /terms and linked from every sign-in screen and the app. Fill both in before you publish the mobile app: Google Play and the App Store require a named contact for privacy requests.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Who runs this server" hint="A person or family name, e.g. The Smith family. Empty: the pages say &quot;the owner of this server&quot;.">
            <Input value={operator} maxLength={100} onChange={(e) => setOperator(e.target.value)} placeholder="The owner of this server" />
          </Field>
          <Field label="Contact email for privacy requests" hint={contactError ?? 'People use it to ask for their data or account to be deleted, or to report abuse. It is public.'}>
            <Input type="email" value={contact} maxLength={254} onChange={(e) => setContact(e.target.value.trim())} placeholder="privacy@example.com" spellCheck={false} aria-invalid={!!contactError} />
          </Field>
        </div>
        <p className="mt-3 text-sm"><a className="text-brand-600 hover:underline dark:text-brand-400" href="/privacy" target="_blank" rel="noopener noreferrer">Open the Privacy Policy</a> &middot; <a className="text-brand-600 hover:underline dark:text-brand-400" href="/terms" target="_blank" rel="noopener noreferrer">Open the Terms of Service</a></p>
      </Section>

      <div className="flex justify-end gap-2">
        {dirty && <Button variant="ghost" onClick={reset}>Discard</Button>}
        <Button variant="primary" onClick={doSave} loading={busy} disabled={!dirty || !!urlError || !!quotaError || !!contactError}>Save changes</Button>
      </div>
    </>
  )
}
