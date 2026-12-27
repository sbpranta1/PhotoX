import { useQuery, useQueryClient } from '@tanstack/react-query'
import { NavLink, Outlet } from 'react-router'
import { Activity, Archive, Clapperboard, HardDrive, LayoutDashboard, LockKeyhole, ListChecks, MapPinned, ScrollText, ShieldCheck, SlidersHorizontal, Users } from 'lucide-react'
import { api, ok, type Settings } from '../../api/client'
import { errMsg, useToast } from '../../lib/toast'
import { cx } from '../../components/ui'

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

export function useSettings() {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => ok(api.GET('/api/admin/settings')) })
  const save = async (patch: DeepPartial<Settings>, msg = 'Settings saved') => {
    try {
      const s = await ok(api.PATCH('/api/admin/settings', { body: patch as never }))
      qc.setQueryData(['admin', 'settings'], s)
      qc.invalidateQueries({ queryKey: ['server-info'] })
      qc.invalidateQueries({ queryKey: ['admin', 'backup'] })
      toast(msg)
      return true
    } catch (e) { toast(errMsg(e), 'error'); return false }
  }
  return { settings: q.data, loading: q.isPending, save }
}

const tabs = [
  { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/admin/users', label: 'Users & invites', icon: Users },
  { to: '/admin/storage', label: 'Storage', icon: HardDrive },
  { to: '/admin/backup', label: 'Backup', icon: Archive },
  { to: '/admin/security', label: 'Sign-in & security', icon: ShieldCheck },
  { to: '/admin/encryption', label: 'Encryption & scanning', icon: LockKeyhole },
  { to: '/admin/transcoding', label: 'Video & GPU', icon: Clapperboard },
  { to: '/admin/maps', label: 'Maps, people & sharing', icon: MapPinned },
  { to: '/admin/general', label: 'General', icon: SlidersHorizontal },
  { to: '/admin/jobs', label: 'Jobs', icon: ListChecks },
  { to: '/admin/audit', label: 'Audit log', icon: ScrollText },
]

export function AdminLayout() {
  return (
    <div className="pb-16">
      <div className="flex items-center gap-2 px-4 pt-4 sm:px-6"><Activity className="size-6 text-brand-500" /><h1 className="text-2xl font-semibold tracking-tight">Administration</h1></div>
      <nav className="no-scrollbar sticky top-0 z-20 mt-3 flex gap-1 overflow-x-auto border-b border-zinc-200 bg-white/90 px-4 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90 sm:px-6">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => cx('flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm font-medium transition',
            isActive ? 'border-brand-500 text-brand-700 dark:text-brand-400' : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200')}>
            <t.icon className="size-4" />{t.label}
          </NavLink>
        ))}
      </nav>
      <div className="mx-auto max-w-6xl space-y-5 px-4 pt-5 sm:px-6"><Outlet /></div>
    </div>
  )
}
