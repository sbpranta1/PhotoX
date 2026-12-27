import { useAuth } from '../../lib/auth'
import { Logo, Button } from '../../components/ui'
import { MfaSection, PasswordSection } from '../Settings'

/** Shown instead of the app when the account must change its password or set up MFA first. */
export function SecurityGate({ need }: { need: 'password' | 'mfa' }) {
  const { refresh, logout } = useAuth()
  return (
    <div className="min-h-full bg-zinc-50 px-4 py-10 dark:bg-zinc-950">
      <div className="mx-auto max-w-2xl">
        <div className="mb-8 flex items-center justify-between"><Logo /><Button variant="ghost" onClick={logout}>Sign out</Button></div>
        {need === 'password' ? <PasswordSection forced onDone={refresh} /> : <MfaSection forced onDone={refresh} />}
      </div>
    </div>
  )
}
