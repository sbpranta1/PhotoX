import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ok, setSealedHandler, setUnauthorizedHandler, type S, type User } from '../api/client'

type AuthState = {
  info: S['ServerInfo'] | undefined
  user: User | null | undefined // undefined = loading, null = signed out
  refresh: () => Promise<void>
  setUser: (u: User | null) => void
  logout: () => Promise<void>
}
const Ctx = createContext<AuthState>(null!)
export const useAuth = () => useContext(Ctx)

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const r = await api.GET('/api/users/me')
      if (r.response.status === 401) return null
      // A 403 here means a gate (forced password change / MFA setup); the user object still comes from login.
      if (r.response.status === 403) return (qc.getQueryData(['me']) as User | null | undefined) ?? null
      return ok(Promise.resolve(r))
    },
    retry: false,
    staleTime: 30_000,
  })
  // Signed out, the server only says what the sign-in screen needs; the configuration (name, map,
  // trash retention, version) arrives with the first read made as a signed-in user, which is why
  // the session is part of the key.
  const info = useQuery({
    queryKey: ['server-info', !!me.data], queryFn: () => ok(api.GET('/api/server/info')), staleTime: 60_000,
    // While locked, notice when someone else unlocks it (another tab, another admin).
    refetchInterval: (q) => (q.state.data && q.state.data.vaultState !== 'unlocked' ? 5000 : false),
  })

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (qc.getQueryData(['me'])) { qc.setQueryData(['me'], null); qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'server-info' && q.queryKey[0] !== 'me' }) }
    })
    setSealedHandler(() => { qc.invalidateQueries({ queryKey: ['server-info'] }) })
  }, [qc])

  const value: AuthState = {
    info: info.data,
    user: me.isPending ? undefined : (me.data ?? null),
    refresh: async () => { await Promise.all([qc.invalidateQueries({ queryKey: ['me'] }), qc.invalidateQueries({ queryKey: ['server-info'] })]) },
    setUser: (u) => qc.setQueryData(['me'], u),
    logout: async () => {
      await api.POST('/api/auth/logout').catch(() => {})
      qc.clear()
      qc.setQueryData(['me'], null)
      location.href = '/login'
    },
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
