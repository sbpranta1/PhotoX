import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Aperture, Archive, ArchiveRestore, ArrowLeft, Calendar, ChevronLeft, ChevronRight, CirclePause, CirclePlay, Download, FileImage, FileVideo, HardDrive, Heart, ImagePlus, Info, Lock, LockOpen, MapPin, MessageCircle, Pencil, Plus, RotateCcw, SlidersHorizontal, Trash2, Upload, User, X, ZoomIn, ZoomOut } from 'lucide-react'
import { api, ApiError, assetUrl, editedUrl, ok, originalUrl, thumbUrl, thumbVer, type AssetDetail, type S, type TimelineAsset } from '../api/client'
import { VideoPlayer } from './VideoPlayer'
import { bytes, duration, parseLocal } from '../lib/format'
import { placeholder } from '../lib/thumbhash'
import { useToast, errMsg } from '../lib/toast'
import { AssetPeople } from '../pages/People'
import { AlbumPicker } from './AlbumPicker'
import { Activity } from './Activity'
import { Editor } from './Editor'
import { bulk, lockBody, saveFromPartner, type Action } from './SelectionBar'
import { confirm, cx, Spinner } from './ui'
import type { View } from './Timeline'

const WEB_IMAGE = /^image\/(jpeg|png|webp|gif|avif|bmp)$/
const MiniMap = lazy(() => import('./MiniMap'))

type Props = { view: View; albumId?: string; items: TimelineAsset[]; index: number; onIndex: (i: number) => void; onClose: () => void; onChanged: () => void }

export function Viewer({ view, albumId, items, index, onIndex, onClose, onChanged }: Props) {
  const qc = useQueryClient()
  const toast = useToast()
  const nav = useNavigate()
  const listed = items[index]!
  const detail = useQuery({ queryKey: ['asset', listed.id], queryFn: () => ok(api.GET('/api/assets/{id}', { params: { path: { id: listed.id } } })) })
  const a = detail.data
  // The detail is fresher than the list (e.g. right after an edit), so let it refresh the picture.
  const item: TimelineAsset = a && a.id === listed.id ? { ...listed, status: a.status, width: a.width, height: a.height, editedAt: a.editedAt, livePhotoVideoId: a.livePhotoVideoId } : listed
  const [editing, setEditing] = useState(false)
  // Live Photo motion: plays once from the button in the top bar (or press and hold on the photo).
  const [live, setLive] = useState(false)
  useEffect(() => setLive(false), [item.id])
  const [talk, setTalk] = useState(false)
  const album = useQuery({ queryKey: ['albums', albumId], queryFn: () => ok(api.GET('/api/albums/{id}', { params: { path: { id: albumId! } } })), enabled: view === 'album' && !!albumId })
  const albumOwner = album.data?.role === 'owner'
  const [info, setInfo] = useState(() => localStorage.getItem('photox.viewer.info') === '1' && innerWidth > 1024)
  const [picker, setPicker] = useState(false)
  const [chrome, setChrome] = useState(true)
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Photos shared into an album by someone else can be viewed and downloaded, not changed.
  const mine = a?.owned !== false
  const hasPrev = index > 0, hasNext = index < items.length - 1
  const prev = useCallback(() => hasPrev && onIndex(index - 1), [hasPrev, index, onIndex])
  const next = useCallback(() => hasNext && onIndex(index + 1), [hasNext, index, onIndex])

  useEffect(() => { localStorage.setItem('photox.viewer.info', info ? '1' : '0') }, [info])
  useEffect(() => {
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = '' }
  }, [])
  // Preload neighbouring previews so arrowing through feels instant.
  useEffect(() => {
    for (const n of [items[index + 1], items[index - 1]]) if (n && n.type === 'image') { const i = new Image(); i.src = thumbUrl(n.id, 'preview', thumbVer(n)) }
  }, [index, items])

  const act = async (action: Action) => {
    if (action === 'delete' && !(await confirm({ title: 'Delete forever?', body: 'This removes the original from the server. It cannot be undone.', confirm: 'Delete forever', danger: true }))) return
    if (action === 'lock' && !(await confirm({ title: 'Move to the Locked folder?', body: lockBody, confirm: 'Move' }))) return
    try {
      await bulk([item.id], action)
      qc.invalidateQueries({ queryKey: ['asset', item.id] })
      onChanged()
      const leaves = action === 'trash' || action === 'delete' || action === 'restore' || action === 'lock' || action === 'unlock' || (action === 'archive' && view !== 'archive') || (action === 'unarchive' && view === 'archive') || (action === 'unfavorite' && view === 'favorites')
      if (leaves) {
        toast(action === 'trash' ? 'Moved to trash' : action === 'archive' ? 'Archived' : action === 'restore' ? 'Restored' : action === 'delete' ? 'Deleted' : action === 'lock' ? 'Moved to the Locked folder' : action === 'unlock' ? 'Moved back to Photos' : 'Updated', 'success',
          action === 'trash' ? { label: 'Undo', run: () => bulk([item.id], 'restore').then(onChanged) } : undefined)
        if (items.length <= 1) onClose()
        else if (!hasNext) onIndex(index - 1)
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NO_PIN') toast('Set up a Locked folder PIN first', 'error', { label: 'Set up', run: () => { onClose(); nav('/locked') } })
      else toast(errMsg(e), 'error')
    }
  }
  const save = async () => {
    try { await saveFromPartner([item.id]); toast('Saved to your library', 'success'); qc.invalidateQueries({ queryKey: ['asset'] }); onChanged() } catch (e) { toast(errMsg(e), 'error') }
  }
  const canEdit = mine && item.type === 'image' && item.status === 'ready' && view !== 'trash' && !!a

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea')) return
      if (picker || editing) return
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft') prev()
      else if (e.key === 'ArrowRight') next()
      else if (e.key === 'i') setInfo((v) => !v)
      else if (e.key === 'e' && canEdit) setEditing(true)
      else if (e.key === 'f' && view !== 'trash' && view !== 'locked' && mine) act(item.isFavorite ? 'unfavorite' : 'favorite')
      else if (e.key === 'Delete' && mine) act(view === 'trash' ? 'delete' : 'trash')
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const poke = () => { setChrome(true); clearTimeout(hideTimer.current); hideTimer.current = setTimeout(() => setChrome(false), 3000) }
  useEffect(() => { poke(); return () => clearTimeout(hideTimer.current) }, [index]) // eslint-disable-line

  return createPortal(
    <div className="fixed inset-0 z-[70] flex bg-black text-white" onMouseMove={poke}>
      <div className="relative min-w-0 flex-1">
        <Stage key={item.id} item={item} mime={a?.mimeType} playLive={live} onLive={setLive} onSwipe={(d) => (d > 0 ? prev() : next())} onTap={() => setChrome((c) => !c)} />
        <div className={cx('absolute inset-x-0 top-0 flex items-center gap-1 bg-gradient-to-b from-black/70 to-transparent p-2 transition-opacity', chrome ? 'opacity-100' : 'pointer-events-none opacity-0')}>
          <IconBtn icon={ArrowLeft} label="Back (Esc)" onClick={onClose} />
          <div className="flex-1" />
          {item.type === 'image' && item.livePhotoVideoId && <IconBtn icon={live ? CirclePause : CirclePlay} label={live ? 'Stop Live Photo' : 'Play Live Photo'} active={live} onClick={() => setLive((v) => !v)} />}
          {view === 'trash' ? (
            <>
              <IconBtn icon={RotateCcw} label="Restore" onClick={() => act('restore')} />
              <IconBtn icon={Trash2} label="Delete forever" onClick={() => act('delete')} />
            </>
          ) : view === 'locked' ? (
            <>
              {canEdit && <IconBtn icon={SlidersHorizontal} label="Edit (E)" onClick={() => setEditing(true)} />}
              <IconBtn icon={Info} label="Info (I)" active={info} onClick={() => setInfo((v) => !v)} />
              <IconBtn icon={Download} label="Download original" href={originalUrl(item.id, true)} />
              <IconBtn icon={LockOpen} label="Move out of Locked folder" onClick={() => act('unlock')} />
              <IconBtn icon={Trash2} label="Delete forever" onClick={() => act('delete')} />
            </>
          ) : (
            <>
              {!mine && a?.ownerName && <span className="mr-2 hidden text-xs text-white/70 sm:inline">{a.fromPartner ? `From ${a.ownerName} (Duo)` : `Shared by ${a.ownerName}`}</span>}
              {a?.fromPartner && <IconBtn icon={ImagePlus} label="Save to my library" onClick={save} />}
              {canEdit && <IconBtn icon={SlidersHorizontal} label="Edit (E)" onClick={() => setEditing(true)} />}
              {mine && <IconBtn icon={Heart} label="Favorite (F)" active={item.isFavorite} onClick={() => act(item.isFavorite ? 'unfavorite' : 'favorite')} />}
              <IconBtn icon={Info} label="Info (I)" active={info} onClick={() => setInfo((v) => !v)} />
              {view === 'album' && albumId && <IconBtn icon={MessageCircle} label="Comments" active={talk} onClick={() => setTalk((v) => !v)} />}
              {mine && <IconBtn icon={Plus} label="Add to album" onClick={() => setPicker(true)} />}
              <IconBtn icon={Download} label="Download original" href={originalUrl(item.id, true)} />
              {mine && (a?.isArchived ? <IconBtn icon={ArchiveRestore} label="Unarchive" onClick={() => act('unarchive')} /> : <IconBtn icon={Archive} label="Archive" onClick={() => act('archive')} />)}
              {mine && <IconBtn icon={Lock} label="Move to Locked folder" onClick={() => act('lock')} />}
              {mine && <IconBtn icon={Trash2} label="Move to trash (Del)" onClick={() => act('trash')} />}
            </>
          )}
        </div>
        {hasPrev && <button aria-label="Previous" onClick={prev} className={cx('absolute left-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-black/40 p-2 transition hover:bg-black/70 sm:block', chrome ? 'opacity-100' : 'opacity-0')}><ChevronLeft className="size-7" /></button>}
        {hasNext && <button aria-label="Next" onClick={next} className={cx('absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-black/40 p-2 transition hover:bg-black/70 sm:block', chrome ? 'opacity-100' : 'opacity-0')}><ChevronRight className="size-7" /></button>}
      </div>
      {talk && view === 'album' && albumId && (
        <aside className="flex w-full max-w-sm shrink-0 flex-col border-l border-white/10 bg-zinc-950 p-4 max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-10">
          <div className="mb-3 flex items-center gap-2">
            <button onClick={() => setTalk(false)} aria-label="Close comments" className="rounded-full p-1.5 hover:bg-white/10"><X className="size-5" /></button>
            <h2 className="text-lg font-medium">Comments</h2>
          </div>
          <Activity dark albumId={albumId} assetId={item.id} isOwner={!!albumOwner} />
        </aside>
      )}
      {info && <InfoPanel a={a} loading={detail.isPending} onClose={() => setInfo(false)} onSaved={() => { qc.invalidateQueries({ queryKey: ['asset', item.id] }); onChanged() }} />}
      {editing && a && <Editor asset={a} onClose={() => setEditing(false)} onSaved={() => onChanged()} />}
      <AlbumPicker ids={[item.id]} open={picker} onClose={() => setPicker(false)} onDone={() => qc.invalidateQueries({ queryKey: ['asset', item.id] })} />
    </div>,
    document.body,
  )
}

/** The photo/video itself: progressive load (blur -> thumb -> preview -> original when zoomed), wheel/pinch zoom, drag pan, swipe. */
function Stage({ item, mime, playLive, onLive, onSwipe, onTap }: { item: TimelineAsset; mime?: string; playLive: boolean; onLive: (on: boolean) => void; onSwipe: (dir: number) => void; onTap: () => void }) {
  const [z, setZ] = useState({ s: 1, x: 0, y: 0 })
  const [loaded, setLoaded] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null)
  const live = item.livePhotoVideoId
  const stopHold = () => { if (hold.current) { clearTimeout(hold.current); hold.current = null } }
  useEffect(() => stopHold, [])
  // The clip plays over the whole photo, so the Live button shows it unzoomed.
  useEffect(() => { if (playLive) setZ({ s: 1, x: 0, y: 0 }) }, [playLive])
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; t: number; moved: boolean } | null>(null)
  const pinch = useRef<{ d: number; s: number } | null>(null)
  const ph = placeholder(item.thumbhash)
  const zoomTo = (s: number, cx = 0, cy = 0) => setZ((p) => {
    const ns = Math.min(8, Math.max(1, s))
    if (ns === 1) return { s: 1, x: 0, y: 0 }
    const k = ns / p.s
    return { s: ns, x: cx - (cx - p.x) * k, y: cy - (cy - p.y) * k }
  })
  const center = (clientX: number, clientY: number) => {
    const b = box.current!.getBoundingClientRect()
    return [clientX - b.left - b.width / 2, clientY - b.top - b.height / 2] as const
  }
  // Edited photos zoom on the edited preview: the original file would show the photo without the edits.
  const showOriginal = z.s > 1.3 && !!mime && WEB_IMAGE.test(mime) && !item.editedAt
  const v = thumbVer(item)
  const aspect = item.width && item.height ? item.width / item.height : undefined

  if (item.type === 'video') {
    return (
      <div className="flex size-full items-center justify-center">
        <VideoPlayer base={assetUrl(item.id)} poster={thumbUrl(item.id, 'preview', thumbVer(item))} downloadUrl={originalUrl(item.id, true)} menuPos="right-3 top-16" className="size-full" />
      </div>
    )
  }
  return (
    <div ref={box} className="flex size-full touch-none items-center justify-center overflow-hidden"
      onWheel={(e) => { const [x, y] = center(e.clientX, e.clientY); zoomTo(z.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), x, y) }}
      onDoubleClick={(e) => { const [x, y] = center(e.clientX, e.clientY); zoomTo(z.s > 1 ? 1 : 2.5, x, y) }}
      onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, ox: z.x, oy: z.y, t: Date.now(), moved: false }; if (live && z.s === 1) hold.current = setTimeout(() => onLive(true), 350) }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d || pinch.current) return
        const dx = e.clientX - d.x, dy = e.clientY - d.y
        if (Math.abs(dx) + Math.abs(dy) > 6) { d.moved = true; stopHold() }
        if (z.s > 1) setZ((p) => ({ ...p, x: d.ox + dx, y: d.oy + dy }))
      }}
      onPointerUp={(e) => {
        const d = drag.current
        drag.current = null
        stopHold()
        if (!d) return
        const dx = e.clientX - d.x
        if (z.s === 1 && d.moved && Math.abs(dx) > 60 && Date.now() - d.t < 600) onSwipe(dx)
        else if (!d.moved && e.pointerType === 'touch') onTap()
      }}
      onTouchStart={(e) => { if (e.touches.length === 2) { const [a, b] = [e.touches[0]!, e.touches[1]!]; pinch.current = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), s: z.s } } }}
      onTouchMove={(e) => { if (e.touches.length === 2 && pinch.current) { const [a, b] = [e.touches[0]!, e.touches[1]!]; const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); const [x, y] = center((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2); zoomTo(pinch.current.s * (d / pinch.current.d), x, y) } }}
      onTouchEnd={(e) => { if (e.touches.length < 2) pinch.current = null }}>
      <div className="relative max-h-full max-w-full" style={{ aspectRatio: aspect, height: aspect ? `min(100%, 100vw / ${aspect})` : undefined, transform: `translate(${z.x}px, ${z.y}px) scale(${z.s})`, transition: drag.current ? 'none' : 'transform .15s ease-out', cursor: z.s > 1 ? 'grab' : 'default' }}>
        {ph && !loaded && <img src={ph} alt="" className="absolute inset-0 size-full object-contain blur-sm" />}
        {!loaded && <img src={thumbUrl(item.id, 'thumb', v)} alt="" className="absolute inset-0 size-full object-contain" />}
        <img src={thumbUrl(item.id, 'preview', v)} alt="" draggable={false} onLoad={() => setLoaded(true)} className="relative size-full object-contain" />
        {showOriginal && <img src={originalUrl(item.id)} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />}
        {live && playLive && (
          // The motion half is usually an iPhone HEVC .MOV: the player picks the original or the converted stream.
          <VideoPlayer base={assetUrl(live)} controls={false} muted fill onEnded={() => onLive(false)} onFail={() => onLive(false)}
            className="pointer-events-none absolute inset-0 size-full" />
        )}
      </div>
      {!loaded && <div className="absolute bottom-6 left-1/2 -translate-x-1/2"><Spinner className="text-white/70" /></div>}
      {z.s > 1 && (
        <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-xs">
          <button aria-label="Zoom out" className="p-1" onClick={() => zoomTo(z.s / 1.5)}><ZoomOut className="size-4" /></button>
          {Math.round(z.s * 100)}%
          <button aria-label="Zoom in" className="p-1" onClick={() => zoomTo(z.s * 1.5)}><ZoomIn className="size-4" /></button>
        </div>
      )}
    </div>
  )
}

type MapConfig = S['MapConfig']

function InfoPanel({ a, loading, onClose, onSaved }: { a?: AssetDetail; loading: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [desc, setDesc] = useState(a?.description ?? '')
  const [editDate, setEditDate] = useState(false)
  const hasGps = a?.latitude != null && a?.longitude != null
  const mapCfg = useQuery({ queryKey: ['map', 'config'], queryFn: () => ok(api.GET('/api/map/config')), staleTime: 5 * 60_000, enabled: hasGps })
  useEffect(() => { setDesc(a?.description ?? '') }, [a?.id, a?.description])
  const save = async (body: { description?: string | null; takenAt?: string }) => {
    if (!a) return
    try { await ok(api.PATCH('/api/assets/{id}', { params: { path: { id: a.id } }, body })); onSaved() } catch (e) { toast(errMsg(e), 'error') }
  }
  const mine = a?.owned !== false
  return (
    <aside className="absolute inset-0 z-10 w-full overflow-y-auto bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100 sm:relative sm:w-96 sm:shrink-0">
      <div className="flex items-center gap-2 p-3">
        <button onClick={onClose} aria-label="Close info" className="rounded-full p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800"><X className="size-5" /></button>
        <h2 className="text-lg font-medium">Info</h2>
      </div>
      {loading || !a ? <div className="flex justify-center p-8"><Spinner /></div> : (() => {
        const when = dateLines(a.takenAt, a.tzOffsetMin)
        const camera = [a.cameraMake && !(a.cameraModel ?? '').toLowerCase().startsWith(a.cameraMake.toLowerCase()) ? a.cameraMake : null, a.cameraModel].filter(Boolean).join(' ')
        const exposure = exposureLine(a)
        const res = a.width && a.height ? `${a.width} × ${a.height}` : null
        const fileSub = a.type === 'video'
          ? [res, a.fps && `${Math.round(a.fps)} fps`, duration(a.durationMs)]
          : [a.width && a.height && `${+((a.width * a.height) / 1e6).toFixed(1)}MP`, res, a.livePhotoVideoId && 'Live Photo']
        const place = [a.city, a.state, a.country].filter(Boolean).join(', ')
        const osm = hasGps ? `https://www.openstreetmap.org/?mlat=${a.latitude}&mlon=${a.longitude}#map=15/${a.latitude}/${a.longitude}` : ''
        const cfg = mapCfg.data as MapConfig | undefined
        const added = new Date(a.createdAt)
        return (
          <div className="px-5 pb-8">
            {mine ? (
              <textarea value={desc} onChange={(e) => setDesc(e.target.value)} onBlur={() => desc !== (a.description ?? '') && save({ description: desc || null })}
                placeholder="Add a description" rows={1} className="mb-4 w-full resize-none border-b border-zinc-300 bg-transparent py-2 text-sm outline-none field-sizing-content focus:border-brand-500 dark:border-zinc-700" />
            ) : a.description ? <p className="mb-4 py-2 text-sm">{a.description}</p> : null}

            {a.albums.length > 0 && (
              <section className="mb-4">
                <h3 className="mb-1 text-sm font-medium">Albums</h3>
                {a.albums.map((al) => (
                  <Link key={al.id} to={`/albums/${al.id}`} className="-mx-2 flex items-center gap-3 rounded-lg p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    {al.coverAssetId
                      ? <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-zinc-200 dark:bg-zinc-800"><img src={thumbUrl(al.coverAssetId)} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} className="size-full object-cover" /></div>
                      : <div className="size-12 shrink-0 rounded-lg bg-zinc-200 dark:bg-zinc-800" />}
                    <div className="min-w-0">
                      <div className="truncate text-sm">{al.title || 'Untitled album'}</div>
                      <Sub>{[`${al.assetCount.toLocaleString()} item${al.assetCount === 1 ? '' : 's'}`, rangeLabel(al.startDate, al.endDate)].filter(Boolean).join(' · ')}</Sub>
                    </div>
                  </Link>
                ))}
              </section>
            )}

            <h3 className="text-sm font-medium">Details</h3>
            <Row icon={Calendar} action={mine && !editDate && (
              <button onClick={() => setEditDate(true)} title="Edit date and time" aria-label="Edit date and time" className="-m-1.5 self-start rounded-full p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"><Pencil className="size-4" /></button>
            )}>
              {editDate && mine ? (
                <input type="datetime-local" step={1} defaultValue={a.takenAt.slice(0, 19)} autoFocus className="input"
                  onBlur={(e) => { setEditDate(false); const v = e.target.value; if (v && v !== a.takenAt.slice(0, 19)) save({ takenAt: v.length === 16 ? v + ':00' : v }) }} />
              ) : (
                <><div>{when.title}</div><Sub>{when.sub}</Sub></>
              )}
            </Row>
            {!mine && a.ownerName && <Row icon={User}><div>Shared by {a.ownerName}</div><Sub>You can view and download this, but only {a.ownerName} can change it.</Sub></Row>}
            {(camera || exposure) && (
              <Row icon={Aperture}>
                <div title={a.lensModel ?? undefined}>{camera || 'Camera'}</div>
                {exposure && <Sub><span className="whitespace-pre-wrap">{exposure}</span></Sub>}
              </Row>
            )}
            <Row icon={a.type === 'video' ? FileVideo : FileImage}>
              <div className="break-all">{a.originalFilename}</div>
              <Sub><span className="whitespace-pre-wrap">{fileSub.filter(Boolean).join('  ')}</span></Sub>
            </Row>
            {a.edits && (
              <Row icon={Pencil}>
                <div>Edited</div>
                <Sub>The original file is kept unchanged. <a href={editedUrl(a.id)} download className="text-brand-600 hover:underline dark:text-brand-400">Download edited copy</a></Sub>
              </Row>
            )}
            <Row icon={Upload}>
              <div>Uploaded {shortDate(added)}</div>
              <Sub>{added.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}{!mine && a.ownerName ? ` by ${a.ownerName}` : ''}</Sub>
            </Row>
            <Row icon={HardDrive}>
              <div>On your server ({bytes(a.sizeBytes)})</div>
              <Sub>Original quality</Sub>
            </Row>
            {hasGps && (
              <>
                <Row icon={MapPin}>
                  <a href={osm} target="_blank" rel="noreferrer" className="hover:underline">{place || 'Location'}</a>
                  <Sub>{a.latitude!.toFixed(5)}, {a.longitude!.toFixed(5)}</Sub>
                </Row>
                {cfg?.enabled && (
                  <Suspense fallback={<div className="h-48 rounded-xl bg-zinc-100 dark:bg-zinc-800" />}>
                    <MiniMap lat={a.latitude!} lon={a.longitude!} tileUrl={cfg.tileUrl} attribution={cfg.attribution} href={osm} />
                  </Suspense>
                )}
              </>
            )}
            {mine && <div className="mt-4"><AssetPeople assetId={a.id} onChanged={onSaved} /></div>}
          </div>
        )
      })()}
    </aside>
  )
}

// Module scope on purpose: components declared inside a render body remount on every render
// (the viewer re-renders on mouse move), which would kill an open date input mid-edit.
function IconBtn({ icon: I, label, onClick, active, href }: { icon: typeof X; label: string; onClick?: () => void; active?: boolean; href?: string }) {
  const cls = cx('flex size-10 items-center justify-center rounded-full text-white transition hover:bg-white/15', active && 'text-brand-400')
  return href
    ? <a href={href} title={label} aria-label={label} className={cls}><I className="size-5" /></a>
    : <button title={label} aria-label={label} onClick={onClick} className={cls}><I className={cx('size-5', active && I === Heart && 'fill-current')} /></button>
}

function Row({ icon: I, children, action }: { icon: typeof X; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex gap-4 py-3">
      <I className="mt-0.5 size-5 shrink-0 text-zinc-500 dark:text-zinc-400" />
      <div className="min-w-0 flex-1 text-sm">{children}</div>
      {action}
    </div>
  )
}
const Sub = ({ children }: { children: React.ReactNode }) => <div className="text-xs text-zinc-500 dark:text-zinc-400">{children}</div>

const gmt = (tz: number) => `GMT${tz >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(tz) / 60)).padStart(2, '0')}:${String(Math.abs(tz) % 60).padStart(2, '0')}`
const sameYear = (d: Date) => d.getFullYear() === new Date().getFullYear()
const shortDate = (d: Date, year = !sameYear(d)) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })

/** "Dec 30" and "Today, 8:38 PM GMT-08:00", like Google Photos. */
function dateLines(takenAt: string, tz: number | null) {
  const d = parseLocal(takenAt)
  const day = new Date(d); day.setHours(0, 0, 0, 0)
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const diff = Math.round((today.getTime() - day.getTime()) / 86400000)
  const rel = diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'short' })
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return { title: shortDate(d), sub: `${rel}, ${time}${tz != null ? ` ${gmt(tz)}` : ''}` }
}

/** "Dec 29 – 30", "Nov 2 – Dec 30", "Dec 30, 2025 – Jan 2, 2026". */
function rangeLabel(start: string | null, end: string | null) {
  if (!start || !end) return null
  const a = parseLocal(start), b = parseLocal(end)
  const years = a.getFullYear() !== b.getFullYear() || !sameYear(b)
  if (a.toDateString() === b.toDateString()) return shortDate(a, years)
  if (!years && a.getMonth() === b.getMonth()) return `${shortDate(a)} – ${b.getDate()}`
  return `${shortDate(a, years)} – ${shortDate(b, years)}`
}

/** "ƒ/1.78  1/30  6.765mm  ISO1000" */
function exposureLine(a: Pick<AssetDetail, 'fNumber' | 'exposureTime' | 'focalLength' | 'iso'>) {
  const t = a.exposureTime && (a.exposureTime.includes('/') ? a.exposureTime : `${a.exposureTime}s`)
  return [a.fNumber && `ƒ/${+a.fNumber.toFixed(2)}`, t, a.focalLength && `${+a.focalLength.toFixed(3)}mm`, a.iso && `ISO${a.iso}`].filter(Boolean).join('  ')
}
