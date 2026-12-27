import { Component, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { AlertTriangle, RotateCw } from 'lucide-react'

/** Catches render errors in one page so the header, sidebar and other pages keep working. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error) { console.error('[page error]', error) }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="mx-auto mt-16 max-w-md px-6 text-center">
        <AlertTriangle className="mx-auto size-10 text-amber-500" />
        <h2 className="mt-3 text-lg font-semibold">Something went wrong on this page</h2>
        <p className="mt-1 text-sm text-zinc-500">Other pages still work. If this keeps happening, tell your admin what you clicked.</p>
        <pre className="mt-4 overflow-x-auto rounded-xl bg-zinc-100 p-3 text-left text-xs text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">{error.message}</pre>
        <button onClick={() => location.reload()} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"><RotateCw className="size-4" />Reload</button>
      </div>
    )
  }
}

/** Resets automatically when you navigate to another page. */
export function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return <Boundary key={pathname}>{children}</Boundary>
}
