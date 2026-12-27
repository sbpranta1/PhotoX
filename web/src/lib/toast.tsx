import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react'
import { cx } from '../components/ui'

type Toast = { id: number; kind: 'success' | 'error' | 'info'; text: string; action?: { label: string; run: () => void } }
type Push = (text: string, kind?: Toast['kind'], action?: Toast['action']) => void
const Ctx = createContext<Push>(() => {})
export const useToast = () => useContext(Ctx)

/** Set by a full-screen overlay that owns the bottom of the window (the editor). */
const Above = createContext<(on: boolean) => void>(() => {})

/** While `active`, toasts move to the top so they cannot sit over an overlay's own controls. */
export function useToastAbove(active: boolean) {
  const claim = useContext(Above)
  useEffect(() => {
    if (!active) return
    claim(true)
    return () => claim(false)
  }, [active, claim])
}

/** Set by a panel that owns the bottom corner on small screens (the uploads panel). */
const Lift = createContext<(on: boolean) => void>(() => {})

/**
 * While `active`, toasts move to the top on small screens only: the panel's
 * height grows with its list, so sitting above it is guesswork, and on large
 * screens the panel is in the corner and the two never meet.
 */
export function useToastLift(active: boolean) {
  const claim = useContext(Lift)
  useEffect(() => {
    if (!active) return
    claim(true)
    return () => claim(false)
  }, [active, claim])
}

let seq = 0
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([])
  const [claims, setClaims] = useState(0)
  const [lifts, setLifts] = useState(0)
  const claim = useCallback((on: boolean) => setClaims((n) => Math.max(0, n + (on ? 1 : -1))), [])
  const lift = useCallback((on: boolean) => setLifts((n) => Math.max(0, n + (on ? 1 : -1))), [])
  const push = useCallback<Push>((text, kind = 'success', action) => {
    const id = ++seq
    setList((l) => [...l.slice(-3), { id, kind, text, action }])
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), kind === 'error' ? 7000 : 4000)
  }, [])
  return (
    <Ctx.Provider value={push}>
      <Above.Provider value={claim}><Lift.Provider value={lift}>{children}</Lift.Provider></Above.Provider>
      <div className={cx('pointer-events-none fixed inset-x-0 z-[100] flex flex-col items-center gap-2 px-4',
        claims > 0 ? 'top-4' : lifts > 0 ? 'top-4 lg:bottom-4 lg:top-auto' : 'bottom-28 lg:bottom-4')}>
        {list.map((t) => (
          <div key={t.id} className="pointer-events-auto flex max-w-lg items-center gap-3 rounded-xl bg-zinc-900 px-4 py-3 text-sm text-white shadow-2xl ring-1 ring-white/10 dark:bg-zinc-800">
            {t.kind === 'success' ? <CheckCircle2 className="size-4 shrink-0 text-emerald-400" /> : t.kind === 'error' ? <AlertTriangle className="size-4 shrink-0 text-red-400" /> : <Info className="size-4 shrink-0 text-brand-400" />}
            <span className="min-w-0 flex-1">{t.text}</span>
            {t.action && <button className="font-semibold text-brand-400 hover:text-brand-100" onClick={() => { t.action!.run(); setList((l) => l.filter((x) => x.id !== t.id)) }}>{t.action.label}</button>}
            <button className="text-zinc-400 hover:text-white" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))} aria-label="Dismiss"><X className="size-4" /></button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
