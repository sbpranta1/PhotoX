import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ChevronLeft, ChevronRight, Download, Lock, X } from 'lucide-react'
import { api, sharedUrl, type S } from '../api/client'
import { localDateTime } from '../lib/format'
import { AssetGrid } from '../components/AssetGrid'
import { Button, Input, Logo, PageSpinner } from '../components/ui'
import { VideoPlayer } from '../components/VideoPlayer'

type PublicAsset = S['PublicAsset']
type Meta = S['PublicShare']
class ShareError extends Error { constructor(public status: number, public code: string, msg: string, public details?: { title?: string; ownerName?: string; serverName?: string }) { super(msg) } }

// Plain fetch wrapper: public pages must not trigger the signed-in "session expired" redirect on 401.
async function pub<T>(p: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await p
  if (response.ok) return data as T
  const e = (error as { error?: { code?: string; message?: string; details?: never } })?.error
  throw new ShareError(response.status, e?.code ?? 'HTTP_' + response.status, e?.message ?? 'Request failed', e?.details)
}

export function PublicSharePage() {
  const { token = '' } = useParams()
  const qc = useQueryClient()
  const meta = useQuery<Meta, ShareError>({ queryKey: ['public', token], queryFn: () => pub(api.GET('/api/shared/{token}', { params: { path: { token } } })), retry: false })
  const assets = useQuery<PublicAsset[], ShareError>({ queryKey: ['public', token, 'assets'], queryFn: () => pub(api.GET('/api/shared/{token}/assets', { params: { path: { token } } })), enabled: meta.isSuccess, retry: false })
  const [open, setOpen] = useState<number | null>(null)
  const m = meta.data
  useEffect(() => { document.title = m ? `${m.title} · ${m.serverName}` : meta.error?.details?.title ?? 'Shared photos' }, [m, meta.error])

  const err = meta.error
  if (meta.isPending) return <div className="h-full"><PageSpinner /></div>
  if (err?.code === 'PASSWORD_REQUIRED') return <Unlock token={token} details={err.details} onDone={() => qc.invalidateQueries({ queryKey: ['public', token] })} />
  if (err) return (
    <Shell>
      <div className="mx-auto mt-24 max-w-md px-6 text-center">
        <AlertTriangle className="mx-auto size-10 text-zinc-400" />
        <h1 className="mt-4 text-xl font-semibold">{err.code === 'LINK_EXPIRED' ? 'This link has expired' : 'Link not available'}</h1>
        <p className="mt-2 text-sm text-zinc-500">{err.code === 'LINK_EXPIRED' ? 'Ask the person who sent it for a new one.' : 'It may have been revoked, or the address is incomplete.'}</p>
      </div>
    </Shell>
  )
  const items = assets.data ?? []
  return (
    <Shell right={m!.allowDownload && items.length > 0 && <a href={sharedUrl.download(token)}><Button variant="primary" size="sm"><Download className="size-4" />Download all</Button></a>}>
      <div className="px-4 pb-4 pt-6 sm:px-6">
        <h1 className="text-3xl font-semibold tracking-tight">{m!.title}</h1>
        <p className="mt-1 text-sm text-zinc-500">Shared by {m!.ownerName} · {m!.assetCount} item{m!.assetCount === 1 ? '' : 's'}{m!.expiresAt && ` · link expires ${new Date(m!.expiresAt).toLocaleDateString()}`}</p>
        {m!.description && <p className="mt-3 max-w-2xl text-sm text-zinc-600 dark:text-zinc-300">{m!.description}</p>}
      </div>
      <div className="px-2 pb-16 sm:px-4">
        {assets.isPending ? <PageSpinner /> : assets.isError ? <p className="p-4 text-sm text-red-600">{assets.error.message}</p>
          : <AssetGrid items={items} onOpen={setOpen} src={(a) => sharedUrl.thumb(token, a.id)} />}
      </div>
      {open != null && items[open] && <PublicViewer token={token} items={items} index={open} onIndex={setOpen} onClose={() => setOpen(null)} allowDownload={m!.allowDownload} />}
    </Shell>
  )
}

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-zinc-200 bg-white/90 px-4 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90 sm:px-6">
        <Logo /><div className="flex-1" />{right}
      </header>
      {children}
    </div>
  )
}

function Unlock({ token, details, onDone }: { token: string; details?: { title?: string; ownerName?: string; serverName?: string }; onDone: () => void }) {
  const [pw, setPw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try { await pub(api.POST('/api/shared/{token}/unlock', { params: { path: { token } }, body: { password: pw } })); onDone() } catch (x) { setError((x as Error).message) }
    setBusy(false)
  }
  return (
    <Shell>
      <form onSubmit={submit} className="card mx-auto mt-20 max-w-sm space-y-4 text-center">
        <Lock className="mx-auto size-8 text-brand-500" />
        <div>
          <h1 className="text-lg font-semibold">{details?.title ?? 'Shared photos'}</h1>
          {details?.ownerName && <p className="text-sm text-zinc-500">Shared by {details.ownerName}. Enter the password they gave you.</p>}
        </div>
        <Input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" aria-invalid={!!error} />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!pw}>Open</Button>
      </form>
    </Shell>
  )
}

function PublicViewer({ token, items, index, onIndex, onClose, allowDownload }: { token: string; items: PublicAsset[]; index: number; onIndex: (i: number) => void; onClose: () => void; allowDownload: boolean }) {
  const a = items[index]!
  const prev = useCallback(() => index > 0 && onIndex(index - 1), [index, onIndex])
  const next = useCallback(() => index < items.length - 1 && onIndex(index + 1), [index, items.length, onIndex])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); else if (e.key === 'ArrowLeft') prev(); else if (e.key === 'ArrowRight') next() }
    window.addEventListener('keydown', k)
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = '' }
  }, [onClose, prev, next])
  const meta = [a.originalFilename, a.cameraModel, a.place].filter(Boolean).join(' · ')
  return createPortal(
    <div className="fixed inset-0 z-[70] flex flex-col bg-black text-white">
      <div className="flex items-center gap-2 p-2">
        <button onClick={onClose} aria-label="Close" className="rounded-full p-2 hover:bg-white/15"><X className="size-5" /></button>
        <div className="min-w-0 flex-1 truncate text-sm text-white/80">{localDateTime(a.takenAt)}{meta && ` · ${meta}`}</div>
        {allowDownload && <a href={sharedUrl.original(token, a.id)} download className="rounded-full p-2 hover:bg-white/15" aria-label="Download"><Download className="size-5" /></a>}
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {a.type === 'video'
          ? <VideoPlayer base={sharedUrl.asset(token, a.id)} poster={sharedUrl.thumb(token, a.id, 'preview')} downloadUrl={allowDownload ? sharedUrl.original(token, a.id, true) : undefined} className="size-full" />
          : <img key={a.id} src={sharedUrl.thumb(token, a.id, 'preview')} alt="" className="max-h-full max-w-full object-contain" />}
        {index > 0 && <button aria-label="Previous" onClick={prev} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/40 p-2 hover:bg-black/70"><ChevronLeft className="size-7" /></button>}
        {index < items.length - 1 && <button aria-label="Next" onClick={next} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/40 p-2 hover:bg-black/70"><ChevronRight className="size-7" /></button>}
      </div>
    </div>,
    document.body,
  )
}
