import { lazy, Suspense } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router'
import { useAuth } from './lib/auth'
import { PageSpinner } from './components/ui'
import { Layout } from './components/Layout'
import { Login } from './pages/auth/Login'
import { Setup } from './pages/auth/Setup'
import { Register } from './pages/auth/Register'
import { SecurityGate } from './pages/auth/Gate'
import { VaultGate } from './pages/auth/Vault'
import { AlbumPage, AlbumsPage, ArchivePage, FavoritesPage, PhotosPage, TrashPage, VideosPage } from './pages/Library'
import { SettingsPage } from './pages/Settings'
import { AdminLayout } from './pages/admin/common'
import { AdminOverview } from './pages/admin/Overview'
import { AdminUsers } from './pages/admin/Users'
import { AdminStorage } from './pages/admin/Storage'
import { AdminBackup } from './pages/admin/Backup'
import { AdminSecurity } from './pages/admin/Security'
import { AdminEncryption } from './pages/admin/Encryption'
import { AdminGeneral } from './pages/admin/General'
import { AdminJobs } from './pages/admin/Jobs'
import { AdminAudit } from './pages/admin/Audit'
import { AdminTranscode } from './pages/admin/Transcode'
import { AdminPlaces } from './pages/admin/Places'
import { SearchPage } from './pages/Explore'
import { DuplicatesPage } from './pages/Duplicates'
import { ImportPage, ImportRunPage } from './pages/Import'
import { SharingPage } from './pages/Sharing'
import { DuoPage } from './pages/Duo'
import { LockedPage } from './pages/Locked'
import { PeoplePage, PersonPage } from './pages/People'
import { PublicSharePage } from './pages/PublicShare'
import { PageBoundary } from './components/ErrorBoundary'

// Leaflet is big; only load it when someone opens the map.
const MapPage = lazy(() => import('./pages/Map').then((m) => ({ default: m.MapPage })))

/** Signed-in area: sends people to setup/sign-in, and enforces forced password change and required MFA. */
function RequireUser() {
  const { info, user } = useAuth()
  const loc = useLocation()
  if (!info || user === undefined) return <div className="h-full"><PageSpinner /></div>
  if (info.setupRequired) return <Navigate to="/setup" replace />
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />
  if (user.mustChangePassword) return <SecurityGate need="password" />
  if (info.mfaRequired && !user.mfaEnabled) return <SecurityGate need="mfa" />
  return <Layout />
}

function RequireAdmin() {
  const { user } = useAuth()
  return user?.role === 'admin' ? <Outlet /> : <Navigate to="/" replace />
}

export function App() {
  return (
    <VaultGate>
    <Routes>
      <Route path="/setup" element={<Setup />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/invite/:token" element={<Register />} />
      <Route path="/s/:token" element={<PageBoundary><PublicSharePage /></PageBoundary>} />
      <Route element={<RequireUser />}>
        <Route index element={<PhotosPage />} />
        <Route path="videos" element={<VideosPage />} />
        <Route path="favorites" element={<FavoritesPage />} />
        <Route path="albums" element={<AlbumsPage />} />
        <Route path="albums/:id" element={<AlbumPage />} />
        <Route path="archive" element={<ArchivePage />} />
        <Route path="trash" element={<TrashPage />} />
        <Route path="search" element={<SearchPage />} />
        <Route path="people" element={<PeoplePage />} />
        <Route path="people/:id" element={<PersonPage />} />
        <Route path="map" element={<Suspense fallback={<PageSpinner />}><MapPage /></Suspense>} />
        <Route path="duplicates" element={<DuplicatesPage />} />
        <Route path="sharing" element={<SharingPage />} />
        <Route path="duo" element={<DuoPage />} />
        <Route path="locked" element={<LockedPage />} />
        <Route path="import" element={<ImportPage />} />
        <Route path="import/:id" element={<ImportRunPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="admin" element={<RequireAdmin />}>
          <Route element={<AdminLayout />}>
            <Route index element={<AdminOverview />} />
            <Route path="users" element={<AdminUsers />} />
            <Route path="storage" element={<AdminStorage />} />
            <Route path="backup" element={<AdminBackup />} />
            <Route path="security" element={<AdminSecurity />} />
            <Route path="encryption" element={<AdminEncryption />} />
            <Route path="transcoding" element={<AdminTranscode />} />
            <Route path="maps" element={<AdminPlaces />} />
            <Route path="general" element={<AdminGeneral />} />
            <Route path="jobs" element={<AdminJobs />} />
            <Route path="audit" element={<AdminAudit />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </VaultGate>
  )
}
