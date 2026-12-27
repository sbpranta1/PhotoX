import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { Apple, Archive, CheckCircle2, ChevronDown, CloudUpload, Copy, CopyCheck, FileArchive, FolderUp, Heart, HeartHandshake, Images, Lock, Link2, LogOut, Map as MapIcon, Menu, Moon, Search, Settings, Shield, Sun, Trash2, Upload, Users, X, XCircle, Image as ImageIcon, Film } from 'lucide-react'
import { api, ok, type S } from '../api/client'
import { useAuth } from '../lib/auth'
import { bytes, pct } from '../lib/format'
import { ScrollCtx } from '../lib/scroll'
import { useToastLift } from '../lib/toast'
import { importPct, invalidateAfterImport } from '../lib/importer'
import { filesFromDrop, useUploads } from '../lib/upload'
import { cx, Logo, Progress } from './ui'
import { PageBoundary } from './ErrorBoundary'

export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  const toggle = () => {
    const d = !dark
    setDark(d)
    document.documentElement.classList.toggle('dark', d)
    localStorage.setItem('photox.theme', d ? 'dark' : 'light')
  }
  return { dark, toggle }
}

const navAll = [
  { to: '/', label: 'Photos', icon: ImageIcon, end: true },
  { to: '/videos', label: 'Videos', icon: Film },
  { to: '/search', label: 'Explore', icon: Search },
  { to: '/people', label: 'People', icon: Users },
  { to: '/map', label: 'Map', icon: MapIcon, needs: 'map' as const },
  { to: '/favorites', label: 'Favorites', icon: Heart },
  { to: '/albums', label: 'Albums', icon: Images },
  { to: '/sharing', label: 'Sharing', icon: Link2 },
  { to: '/duo', label: 'Duo', icon: HeartHandshake, needs: 'duo' as const },
  { to: '/duplicates', label: 'Duplicates', icon: CopyCheck },
  { to: '/archive', label: 'Archive', icon: Archive },
  { to: '/locked', label: 'Locked folder', icon: Lock },
  { to: '/trash', label: 'Trash', icon: Trash2 },
]

/** Tabs in the floating bar on phones and tablets; everything else lives behind "More". */
const pillTabs = [
  { to: '/', label: 'Photos', icon: ImageIcon, end: true },
  { to: '/search', label: 'Explore', icon: Search },
  { to: '/albums', label: 'Albums', icon: Images },
  { to: '/favorites', label: 'Favorites', icon: Heart },
]

/**
 * Frosted pill that floats above the page with a darker inset pill sliding to the active tab
 * (the Slack / iOS 26 style). Hidden on desktop, where the sidebar takes over.
 */
function FloatingNav({ onMore, moreOpen }: { onMore: () => void; moreOpen: boolean }) {
  const loc = useLocation()
  const tabIndex = pillTabs.findIndex((t) => (t.end ? loc.pathname === t.to : loc.pathname === t.to || loc.pathname.startsWith(`${t.to}/`)))
  const active = moreOpen || tabIndex < 0 ? pillTabs.length : tabIndex
  const n = pillTabs.length + 1
  const tab = (on: boolean) => cx('relative z-10 flex h-full flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[12.5px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand-500',
    on ? 'text-brand-600 dark:text-brand-400' : 'text-zinc-800 dark:text-zinc-100')
  return (
    <nav aria-label="Main" className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:hidden">
      <div className="pointer-events-auto relative flex h-[68px] w-full max-w-[520px] rounded-full border border-black/5 bg-gradient-to-b from-white/90 to-zinc-100/90 p-[5px] shadow-[0_10px_30px_rgba(0,0,0,0.18)] backdrop-blur-xl dark:border-white/10 dark:from-zinc-800/90 dark:to-zinc-900/90 dark:shadow-[0_10px_30px_rgba(0,0,0,0.55)]">
        <span aria-hidden className="absolute inset-y-[5px] left-[5px] rounded-full bg-white shadow-sm transition-transform duration-300 ease-[cubic-bezier(.34,1.4,.64,1)] motion-reduce:transition-none dark:bg-black/45 dark:shadow-none"
          style={{ width: `calc((100% - 10px) / ${n})`, transform: `translateX(${active * 100}%)` }} />
        {pillTabs.map((t, i) => (
          <NavLink key={t.to} to={t.to} end={t.end} className={tab(i === active)} aria-current={i === active ? 'page' : undefined}>
            <t.icon className={cx('size-6 transition-transform', i === active && 'scale-110')} strokeWidth={i === active ? 2.4 : 2} />{t.label}
          </NavLink>
        ))}
        <button type="button" onClick={onMore} className={tab(active === pillTabs.length)} aria-expanded={moreOpen} aria-label="More">
          <Menu className={cx('size-6 transition-transform', active === pillTabs.length && 'scale-110')} />More
        </button>
      </div>
    </nav>
  )
}

/** Header search: Enter goes to /search?q=..., and the box mirrors the current query while on that page. */
function SearchBox() {
  const loc = useLocation()
  const navigate = useNavigate()
  const current = loc.pathname === '/search' ? new URLSearchParams(loc.search).get('q') ?? '' : ''
  const [q, setQ] = useState(current)
  useEffect(() => setQ(current), [current])
  const go = (e: FormEvent) => {
    e.preventDefault()
    const p = loc.pathname === '/search' ? new URLSearchParams(loc.search) : new URLSearchParams()
    if (q.trim()) p.set('q', q.trim()); else p.delete('q')
    const qs = p.toString()
    navigate(`/search${qs ? `?${qs}` : ''}`)
  }
  return (
    <form onSubmit={go} className="relative mx-2 hidden max-w-2xl flex-1 sm:block" role="search">
      <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-zinc-400" />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by place, camera, file name or year"
        className="h-11 w-full rounded-full border border-transparent bg-zinc-100 pl-12 pr-10 text-sm outline-none transition placeholder:text-zinc-500 focus:border-zinc-300 focus:bg-white focus:shadow-md dark:bg-zinc-900 dark:focus:border-zinc-700 dark:focus:bg-zinc-900" />
      {q && <button type="button" onClick={() => { setQ(''); if (loc.pathname === '/search') navigate('/search') }} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800" aria-label="Clear search"><X className="size-4" /></button>}
    </form>
  )
}

export function Layout() {
  const { user, logout, info } = useAuth()
  const uploads = useUploads()
  const scrollRef = useRef<HTMLElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const dirRef = useRef<HTMLInputElement>(null)
  const [drawer, setDrawer] = useState(false)
  const [menu, setMenu] = useState(false)
  const [uploadMenu, setUploadMenu] = useState(false)
  const [dragging, setDragging] = useState(false)
  const loc = useLocation()
  const nav2 = useNavigate()
  const theme = useTheme()
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => ok(api.GET('/api/users/me/usage')), staleTime: 30_000 })
  const nav = navAll.filter((n) => (n.needs !== 'map' || info?.mapEnabled) && (n.needs !== 'duo' || info?.duoEnabled))
  const albumId = loc.pathname.match(/^\/albums\/([0-9a-f-]{36})/)?.[1]

  useEffect(() => { setDrawer(false); setMenu(false) }, [loc.pathname])
  useEffect(() => { document.title = info?.name && info.name !== 'PhotoX' ? `${info.name} · PhotoX` : 'PhotoX' }, [info?.name])

  // Drop files or whole folders anywhere to upload.
  useEffect(() => {
    let depth = 0
    const isFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => { if (!isFiles(e)) return; depth++; setDragging(true) }
    const leave = (e: DragEvent) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setDragging(false) }
    const over = (e: DragEvent) => { if (isFiles(e)) e.preventDefault() }
    const drop = async (e: DragEvent) => {
      if (!isFiles(e)) return
      e.preventDefault(); depth = 0; setDragging(false)
      uploads.add(await filesFromDrop(e.dataTransfer!), { albumId })
    }
    window.addEventListener('dragenter', enter); window.addEventListener('dragleave', leave); window.addEventListener('dragover', over); window.addEventListener('drop', drop)
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave); window.removeEventListener('dragover', over); window.removeEventListener('drop', drop) }
  }, [uploads, albumId])

  const u = usage.data
  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-3">
      {nav.map((n) => (
        <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx('flex h-11 items-center gap-4 rounded-full px-4 text-sm font-medium transition',
          isActive ? 'bg-brand-100 text-brand-700 dark:bg-brand-500/15 dark:text-brand-400' : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900')}>
          <n.icon className="size-5" />{n.label}
        </NavLink>
      ))}
      <div className="my-2 border-t border-zinc-200 dark:border-zinc-800" />
      {user?.role === 'admin' && (
        <NavLink to="/admin" className={({ isActive }) => cx('flex h-11 items-center gap-4 rounded-full px-4 text-sm font-medium transition', isActive ? 'bg-brand-100 text-brand-700 dark:bg-brand-500/15 dark:text-brand-400' : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900')}>
          <Shield className="size-5" />Administration
        </NavLink>
      )}
      <NavLink to="/settings" className={({ isActive }) => cx('flex h-11 items-center gap-4 rounded-full px-4 text-sm font-medium transition', isActive ? 'bg-brand-100 text-brand-700 dark:bg-brand-500/15 dark:text-brand-400' : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900')}>
        <Settings className="size-5" />Settings
      </NavLink>
      <div className="mt-auto px-4 pb-2 pt-4 text-xs text-zinc-500 dark:text-zinc-400">
        {u && (
          <>
            <div className="mb-2 flex items-center gap-2 font-medium text-zinc-700 dark:text-zinc-300"><CloudUpload className="size-4" />Storage</div>
            {u.quotaBytes ? <Progress value={pct(u.bytes, u.quotaBytes)} tone={pct(u.bytes, u.quotaBytes) > 90 ? 'red' : 'brand'} className="mb-2 h-1.5" /> : null}
            <div>{bytes(u.bytes)}{u.quotaBytes ? ` of ${bytes(u.quotaBytes)}` : ''} used</div>
            <div className="mt-0.5">{u.photos.toLocaleString()} photos · {u.videos.toLocaleString()} videos</div>
          </>
        )}
      </div>
    </nav>
  )

  const initials = (user?.name || user?.email || '?').split(/\s+/).map((s) => s[0]).slice(0, 2).join('').toUpperCase()
  return (
    <div className="flex h-full flex-col">
      <header className="z-30 flex h-16 shrink-0 items-center gap-2 px-2 sm:px-4">
        <NavLink to="/" className="mr-4 shrink-0 px-2"><Logo /></NavLink>
        <SearchBox />
        <div className="flex-1 sm:hidden" />
        <NavLink to="/search" className="rounded-full p-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900 sm:hidden" aria-label="Search"><Search className="size-5" /></NavLink>
        <ImportProgress />
        <div className="relative">
          <button onClick={() => setUploadMenu((v) => !v)} className="flex h-10 items-center gap-2 rounded-full px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900">
            <Upload className="size-5" /><span className="hidden sm:inline">Upload</span><ChevronDown className="hidden size-4 sm:block" />
          </button>
          {uploadMenu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setUploadMenu(false)} />
              <div className="absolute right-0 z-50 mt-1 w-56 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
                <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setUploadMenu(false); fileRef.current?.click() }}><Upload className="size-4" />Photos & videos</button>
                <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setUploadMenu(false); dirRef.current?.click() }}><FolderUp className="size-4" />A whole folder</button>
                <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />
                <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setUploadMenu(false); nav2('/import?source=google') }}><Images className="size-4" />Import from Google Photos</button>
                <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setUploadMenu(false); nav2('/import?source=apple') }}><Apple className="size-4" />Import from iCloud</button>
                <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setUploadMenu(false); nav2('/import?source=generic') }}><FileArchive className="size-4" />Import a folder or zip</button>
                <div className="border-t border-zinc-200 px-4 py-2 text-xs text-zinc-500 dark:border-zinc-800">Tip: you can also drag & drop files or folders anywhere.</div>
              </div>
            </>
          )}
        </div>
        <input ref={fileRef} type="file" multiple accept="image/*,video/*,.heic,.heif,.dng,.cr2,.cr3,.nef,.arw,.raf,.orf,.rw2" hidden onChange={(e) => { uploads.add([...(e.target.files ?? [])], { albumId }); e.target.value = '' }} />
        <input ref={dirRef} type="file" multiple hidden {...({ webkitdirectory: '' } as object)} onChange={(e) => { uploads.add([...(e.target.files ?? [])], { albumId }); e.target.value = '' }} />
        <button onClick={theme.toggle} className="rounded-full p-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900" aria-label="Toggle dark mode">{theme.dark ? <Sun className="size-5" /> : <Moon className="size-5" />}</button>
        <div className="relative">
          <button onClick={() => setMenu((v) => !v)} className="ml-1 flex size-9 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-accent-500 text-sm font-semibold text-white" aria-label="Account">{initials}</button>
          {menu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
              <div className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
                <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                  <div className="truncate text-sm font-medium">{user?.name}</div>
                  <div className="truncate text-xs text-zinc-500">{user?.email}</div>
                </div>
                <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => nav2('/settings')}><Settings className="size-4" />Settings</button>
                {user?.role === 'admin' && <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => nav2('/admin')}><Shield className="size-4" />Administration</button>}
                <button className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-red-600 hover:bg-zinc-100 dark:text-red-400 dark:hover:bg-zinc-800" onClick={logout}><LogOut className="size-4" />Sign out</button>
              </div>
            </>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 overflow-y-auto lg:block">{sidebar}</aside>
        {drawer && (
          <div className="fixed inset-0 z-[60] lg:hidden">
            <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
            <div className="absolute inset-y-0 left-0 w-72 bg-white shadow-2xl dark:bg-zinc-950">
              <div className="flex h-16 items-center justify-between px-4"><Logo /><button onClick={() => setDrawer(false)} aria-label="Close" className="rounded-full p-2 hover:bg-zinc-100 dark:hover:bg-zinc-900"><X className="size-5" /></button></div>
              {sidebar}
            </div>
          </div>
        )}
        <ScrollCtx.Provider value={scrollRef}>
          <main ref={scrollRef} className="relative min-w-0 flex-1 overflow-y-auto" style={{ overflowAnchor: 'auto' }}>
            <PageBoundary><Outlet /></PageBoundary>
            {/* Room for the floating bar (68px plus its own bottom gap) so the last row of photos is reachable. */}
            <div aria-hidden className="lg:hidden" style={{ height: 'calc(7rem + env(safe-area-inset-bottom))' }} />
          </main>
        </ScrollCtx.Provider>
      </div>
      <FloatingNav onMore={() => setDrawer((v) => !v)} moreOpen={drawer} />
      <UploadPanel />
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[90] flex items-center justify-center bg-brand-600/15 backdrop-blur-sm">
          <div className="rounded-3xl border-2 border-dashed border-brand-500 bg-white/90 px-12 py-10 text-center shadow-2xl dark:bg-zinc-900/90">
            <CloudUpload className="mx-auto size-12 text-brand-500" />
            <div className="mt-3 text-lg font-semibold">Drop to upload</div>
            <div className="text-sm text-zinc-500">Photos, videos or whole folders</div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * A running import carries on server-side, so every page shows how far along it is. It sits in the header
 * rather than floating: the bottom of a phone screen already belongs to the nav pill, the uploads panel
 * and lifted toasts, and a fourth thing down there would land on top of one of them.
 */
function ImportProgress() {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['imports'],
    queryFn: () => ok(api.GET('/api/imports')),
    refetchInterval: (query) => ((query.state.data ?? []).some((i) => !i.finished) ? 2000 : 30_000),
    staleTime: 1000,
  })
  const run = (q.data ?? []).find((i) => i.status === 'indexing' || i.status === 'importing')
  // The progress page keeps ['import', id] up to date from its SSE stream. Reading that entry when it exists
  // (never fetching it: this is the same cache, not a second request) is what makes the pill and the page
  // agree to the percent instead of drifting by one poll.
  const fresh = useQuery<S['ImportStatus']>({ queryKey: ['import', run?.id], queryFn: skipToken, enabled: false }).data
  const live = fresh && run && fresh.id === run.id && !fresh.finished ? fresh : run

  // Finishing changes the library itself, so the refresh has to happen wherever the person is standing.
  const watched = useRef(new Set<string>())
  useEffect(() => {
    for (const i of q.data ?? []) {
      if (!i.finished) watched.current.add(i.id)
      else if (watched.current.delete(i.id)) invalidateAfterImport(qc)
    }
  }, [q.data, qc])

  if (!run || !live) return null
  const done = importPct(live)
  return (
    <NavLink to={`/import/${run.id}`} aria-label={`Import in progress, ${done}%`} title={`${live.phase ?? 'Importing'} · ${live.imported.toLocaleString()} imported`}
      className="flex h-10 items-center gap-2 rounded-full bg-brand-100 px-3 text-sm font-medium text-brand-700 transition hover:bg-brand-200 dark:bg-brand-500/15 dark:text-brand-300 dark:hover:bg-brand-500/25">
      <FileArchive className="size-4 shrink-0 animate-pulse" />
      <span className="hidden sm:inline">Importing</span>
      <span className="tabular-nums">{done}%</span>
    </NavLink>
  )
}

function UploadPanel() {
  const { items, clear, active } = useUploads()
  const [collapsed, setCollapsed] = useState(false)
  // On small screens this panel owns the bottom of the window, so toasts move out of its way.
  useToastLift(items.length > 0)
  if (!items.length) return null
  const done = items.filter((i) => i.state === 'done').length
  const dupes = items.filter((i) => i.state === 'duplicate').length
  const errors = items.filter((i) => i.state === 'error')
  const total = items.reduce((s, i) => s + i.size, 0)
  const loaded = items.reduce((s, i) => s + (i.state === 'queued' ? 0 : i.loaded), 0)
  const remaining = items.filter((i) => i.state === 'queued' || i.state === 'uploading').length
  return (
    <div className="fixed bottom-28 right-4 z-[60] lg:bottom-4 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-center gap-3 px-4 py-3">
        {active ? <CloudUpload className="size-5 animate-pulse text-brand-500" /> : errors.length ? <XCircle className="size-5 text-red-500" /> : <CheckCircle2 className="size-5 text-emerald-500" />}
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{active ? `Uploading ${remaining} item${remaining === 1 ? '' : 's'}…` : 'Upload complete'}</div>
          <div className="text-xs text-zinc-500">{done} added{dupes ? ` · ${dupes} already in library` : ''}{errors.length ? ` · ${errors.length} failed` : ''} · {bytes(loaded)} / {bytes(total)}</div>
        </div>
        <button onClick={() => setCollapsed((c) => !c)} className="rounded-full p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Toggle details"><ChevronDown className={cx('size-4 transition', collapsed && 'rotate-180')} /></button>
        {!active && <button onClick={clear} className="rounded-full p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Dismiss"><X className="size-4" /></button>}
      </div>
      {active && <Progress value={pct(loaded, total)} className="h-1 rounded-none" />}
      {!collapsed && (
        <ul className="max-h-56 overflow-y-auto border-t border-zinc-200 text-xs dark:border-zinc-800">
          {[...items].reverse().slice(0, 200).map((i) => (
            <li key={i.key} className="flex items-center gap-2 px-4 py-1.5">
              <span className="min-w-0 flex-1 truncate" title={i.error ?? i.name}>{i.name}</span>
              {i.state === 'uploading' && <span className="text-zinc-500">{Math.round(pct(i.loaded, i.size))}%</span>}
              {i.state === 'queued' && <span className="text-zinc-400">waiting</span>}
              {i.state === 'done' && <CheckCircle2 className="size-4 text-emerald-500" />}
              {i.state === 'duplicate' && <span title="Already in your library"><Copy className="size-4 text-zinc-400" /></span>}
              {i.state === 'error' && <span className="text-red-500" title={i.error}>failed</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function PageHeader({ title, children, sub }: { title: ReactNode; children?: ReactNode; sub?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 pb-2 pt-4 sm:px-6">
      <div className="min-w-0 flex-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {sub && <div className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{sub}</div>}
      </div>
      {children}
    </div>
  )
}
