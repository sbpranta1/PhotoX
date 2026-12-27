import type { ReactNode } from 'react'
import { Logo } from '../../components/ui'

const legalLink = 'font-medium text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-brand-600 hover:decoration-brand-400 dark:text-zinc-300 dark:decoration-zinc-600 dark:hover:text-brand-400'

/** Privacy Policy and Terms are server pages (/privacy, /terms); a new tab keeps whatever was typed here. */
export function LegalLink({ to, children, className = legalLink }: { to: 'privacy' | 'terms'; children: ReactNode; className?: string }) {
  return <a href={`/${to}`} target="_blank" rel="noopener noreferrer" className={`whitespace-nowrap ${className}`}>{children}</a>
}

export function AuthShell({ title, sub, children, footer, consent }: { title: string; sub?: ReactNode; children: ReactNode; footer?: ReactNode; consent?: boolean }) {
  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden bg-zinc-50 px-4 py-10 dark:bg-zinc-950">
      <div className="pointer-events-none absolute -left-32 -top-32 size-96 rounded-full bg-brand-400/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -right-32 size-96 rounded-full bg-accent-500/20 blur-3xl" />
      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex justify-center"><Logo className="scale-125" /></div>
        <div className="rounded-3xl border border-zinc-200 bg-white p-7 shadow-xl shadow-zinc-900/5 dark:border-zinc-800 dark:bg-zinc-900">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {sub && <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{sub}</p>}
          <div className="mt-6">{children}</div>
          {consent && (
            <p className="mt-5 text-center text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              By continuing, you agree to our <LegalLink to="privacy">Privacy Policy</LegalLink> and <LegalLink to="terms">Terms of Service</LegalLink>.
            </p>
          )}
        </div>
        {footer && <div className="mt-6 text-center text-sm text-zinc-500">{footer}</div>}
        <nav aria-label="Legal" className="mt-6 flex justify-center gap-2 text-xs text-zinc-400">
          <LegalLink to="privacy" className="hover:text-zinc-600 dark:hover:text-zinc-300">Privacy Policy</LegalLink>
          <span aria-hidden>&middot;</span>
          <LegalLink to="terms" className="hover:text-zinc-600 dark:hover:text-zinc-300">Terms of Service</LegalLink>
        </nav>
      </div>
    </div>
  )
}

export function GoogleButton({ href, label = 'Continue with Google' }: { href: string; label?: string }) {
  return (
    <a href={href} className="flex h-10 w-full items-center justify-center gap-3 rounded-xl border border-zinc-300 bg-white text-sm font-medium text-zinc-800 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800">
      <svg viewBox="0 0 48 48" className="size-4" aria-hidden><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
      {label}
    </a>
  )
}

export function Divider() {
  return <div className="my-5 flex items-center gap-3 text-xs text-zinc-400"><span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />or<span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" /></div>
}

export function Alert({ children, tone = 'red' }: { children: ReactNode; tone?: 'red' | 'amber' | 'blue' }) {
  const c = tone === 'red' ? 'bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300' : tone === 'amber' ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300' : 'bg-sky-50 text-sky-800 dark:bg-sky-500/10 dark:text-sky-300'
  return <div className={`mb-4 rounded-xl px-3 py-2.5 text-sm ${c}`}>{children}</div>
}
