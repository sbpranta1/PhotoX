import { useEffect, useMemo, useState } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import type { Settings } from '../../api/client'
import { useAuth } from '../../lib/auth'
import { useToast } from '../../lib/toast'
import { Button, Field, Input, PageSpinner, Section, Switch } from '../../components/ui'
import { useSettings } from './common'

type Draft = { auth: Settings['auth']; registration: Settings['registration'] }

export function AdminSecurity() {
  const { settings, save } = useSettings()
  const { user } = useAuth()
  const toast = useToast()
  const [d, setD] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const pick = (s: Settings): Draft => structuredClone({ auth: s.auth, registration: s.registration })
  useEffect(() => { if (settings && !d) setD(pick(settings)) }, [settings, d])
  const dirty = useMemo(() => !!d && !!settings && JSON.stringify(d) !== JSON.stringify(pick(settings)), [d, settings])
  if (!d || !settings) return <PageSpinner />

  const auth = (p: Partial<Draft['auth']>) => setD({ ...d, auth: { ...d.auth, ...p } })
  const google = (p: Partial<Draft['auth']['google']>) => auth({ google: { ...d.auth.google, ...p } })
  const base = (settings.server.externalUrl || window.location.origin).replace(/\/$/, '')
  const redirectUri = `${base}/api/auth/google/callback`
  const googleReady = !!d.auth.google.clientId && !!d.auth.google.clientSecret
  const lockout = !d.auth.passwordLoginEnabled && (!d.auth.google.enabled || !googleReady || !user?.googleLinked)

  const doSave = async () => {
    setBusy(true)
    // Registration only touches "enabled"; the default quota lives on the General tab.
    if (await save({ auth: d.auth, registration: { enabled: d.registration.enabled } })) setD(undefined)
    setBusy(false)
  }

  return (
    <>
      <Section title="Accounts" description="PhotoX is invite-only by default. Admins add people from Users & invites.">
        <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
          <Switch label="Open sign-up" description="Let anyone who can reach this server create an account without an invite. Leave this off unless the server is only reachable on your home network or VPN."
            checked={d.registration.enabled} onChange={(enabled) => setD({ ...d, registration: { ...d.registration, enabled } })} />
          <Switch label="Require two-factor authentication" description="Every user must set up an authenticator app before they can use PhotoX. Users without it are sent to the setup screen at their next request."
            checked={d.auth.mfaRequired} onChange={(mfaRequired) => auth({ mfaRequired })} />
          <Switch label="Password sign-in" description="Turn off to allow Google sign-in only. Accounts keep their passwords, so you can turn it back on later."
            checked={d.auth.passwordLoginEnabled} onChange={(passwordLoginEnabled) => auth({ passwordLoginEnabled })} />
        </div>
        {lockout && (
          <p className="mt-2 rounded-xl bg-red-50 p-3 text-sm text-red-800 dark:bg-red-500/10 dark:text-red-200">
            With password sign-in off, you can only sign in with Google. Enable and configure Google below and link it to your own account (Settings → Google) first, or you will lock yourself out.
          </p>
        )}
        <div className="mt-3 max-w-xs">
          <Field label="Stay signed in for (days)" hint="Sessions expire after this long without use. Signing out from Settings revokes a device immediately.">
            <Input type="number" min={1} max={365} value={d.auth.sessionDays} onChange={(e) => auth({ sessionDays: Math.min(365, Math.max(1, Number(e.target.value) || 1)) })} />
          </Field>
        </div>
      </Section>

      <Section title="Sign in with Google" description="Lets family members use their Google account instead of a password. Only people who already have a PhotoX account (or an invite) can get in.">
        <Switch label="Enable Google sign-in" checked={d.auth.google.enabled} onChange={(enabled) => google({ enabled })} disabled={!googleReady && !d.auth.google.enabled} description={!googleReady ? 'Enter a client ID and secret first.' : undefined} />
        <ol className="mb-4 mt-2 list-decimal space-y-1 pl-5 text-sm text-zinc-600 dark:text-zinc-300">
          <li>Open the <a className="inline-flex items-center gap-1 text-brand-700 underline dark:text-brand-400" href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Google Cloud credentials page<ExternalLink className="size-3" /></a> and create a project.</li>
          <li>Configure the OAuth consent screen (External, add your family as test users or publish it).</li>
          <li>Create an <b>OAuth client ID</b> of type <b>Web application</b> and add this authorized redirect URI:</li>
        </ol>
        <div className="mb-4 flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-lg bg-zinc-100 px-3 py-2 text-xs dark:bg-zinc-800">{redirectUri}</code>
          <Button size="sm" onClick={() => { navigator.clipboard.writeText(redirectUri); toast('Copied') }}><Copy className="size-4" />Copy</Button>
        </div>
        {!settings.server.externalUrl && <p className="mb-4 text-xs text-amber-700 dark:text-amber-300">No public URL is set (General tab), so this uses the address in your browser. Google requires HTTPS for anything other than localhost.</p>}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Client ID"><Input value={d.auth.google.clientId} onChange={(e) => google({ clientId: e.target.value.trim() })} placeholder="1234-abc.apps.googleusercontent.com" spellCheck={false} /></Field>
          <Field label="Client secret"><Input type="password" value={d.auth.google.clientSecret} onChange={(e) => google({ clientSecret: e.target.value.trim() })} onFocus={(e) => e.target.select()} autoComplete="new-password" /></Field>
        </div>
        <Switch label="Link by email" description="When someone signs in with Google for the first time, attach it to the existing PhotoX account with the same verified email. Off means each user links Google themselves from Settings."
          checked={d.auth.google.autoLinkByEmail} onChange={(autoLinkByEmail) => google({ autoLinkByEmail })} />
      </Section>

      {dirty && (
        <div className="sticky bottom-4 z-10 flex justify-end gap-2">
        <Button variant="ghost" className="bg-white dark:bg-zinc-900" onClick={() => setD(pick(settings))}>Discard</Button>
        <Button variant="primary" className="shadow-lg" onClick={doSave} loading={busy}>Save changes</Button>
      </div>
      )}
    </>
  )
}
