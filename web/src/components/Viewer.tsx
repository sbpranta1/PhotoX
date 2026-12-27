import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, ArrowLeft, Calendar, Camera, ChevronLeft, ChevronRight, Download, FileImage, Heart, ImagePlus, Images, Info, Lock, LockOpen, MapPin, MessageCircle, Pencil, Plus, Radio, RotateCcw, SlidersHorizontal, Trash2, User, X, ZoomIn, ZoomOut } from 'lucide-react'
import { api, ApiError, editedUrl, ok, originalUrl, thumbUrl, thumbVer, videoUrl, type AssetDetail, type TimelineAsset } from '../api/client'
import { bytes, localDateTime } from '../lib/format'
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

type Props = { view: View; albumId?: string; items: TimelineAsset[]; index: number; onIndex: (i: number) => void; onClose: () => void; onChanged: () => void }

export function Viewer({ view, albumId, items, index, onIndex, onClose, onChanged }: Props) {
  const qc = useQueryClient()
  const toast = useToast()
  const nav = useNavigate()
  const listed = items[index]!
  const detail = useQuery({ queryKey: ['asset', listed.id], queryFn: () => ok(api.GET('/api/assets/{id}', { params: { path: { id: listed.id } } })) })
  const a = detail.data
  // The detail is fresher than the list (e.g. right after an edit), so let it refresh the picture.
  const item: TimelineAsset = a && a.id === listed.id ? { ...listed, status: a.status, width: a.width, height: a.height, editedAt: a.editedAt } : listed
  const [editing, setEditing] = useState(false)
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
        <Stage key={item.id} item={item} mime={a?.mimeType} onSwipe={(d) => (d > 0 ? prev() : next())} onTap={() => setChrome((c) => !c)} />
        <div className={cx('absolute inset-x-0 top-0 flex items-center gap-1 bg-gradient-to-b from-black/70 to-transparent p-2 transition-opacity', chrome ? 'opacity-100' : 'pointer-events-none opacity-0')}>
          <IconBtn icon={ArrowLeft} label="Back (Esc)" onClick={onClose} />
          <div className="flex-1" />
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
function Stage({ item, mime, onSwipe, onTap }: { item: TimelineAsset; mime?: string; onSwipe: (dir: number) => void; onTap: () => void }) {
  const [z, setZ] = useState({ s: 1, x: 0, y: 0 })
  const [loaded, setLoaded] = useState(false)
  const [videoError, setVideoError] = useState(false)
  const [playLive, setPlayLive] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null)
  const live = item.livePhotoVideoId
  const stopHold = () => { if (hold.current) { clearTimeout(hold.current); hold.current = null } }
  useEffect(() => stopHold, [])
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
        {videoError ? (
          <div className="text-center text-sm text-zinc-300">
            <p>This video format can't play in the browser yet.</p>
            <a className="mt-3 inline-block rounded-xl bg-white/10 px-4 py-2 hover:bg-white/20" href={originalUrl(item.id, true)}>Download original</a>
          </div>
        ) : (
          <video src={videoUrl(item.id)} poster={thumbUrl(item.id, 'preview', thumbVer(item))} controls autoPlay playsInline className="max-h-full max-w-full" onError={() => setVideoError(true)} />
        )}
      </div>
    )
  }
  return (
    <div ref={box} className="flex size-full touch-none items-center justify-center overflow-hidden"
      onWheel={(e) => { const [x, y] = center(e.clientX, e.clientY); zoomTo(z.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), x, y) }}
      onDoubleClick={(e) => { const [x, y] = center(e.clientX, e.clientY); zoomTo(z.s > 1 ? 1 : 2.5, x, y) }}
      onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, ox: z.x, oy: z.y, t: Date.now(), moved: false }; if (live && z.s === 1) hold.current = setTimeout(() => setPlayLive(true), 350) }}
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
          <video src={videoUrl(live)} muted autoPlay playsInline className="absolute inset-0 size-full object-contain"
            onEnded={() => setPlayLive(false)} onError={() => setPlayLive(false)} />
        )}
      </div>
      {!loaded && <div className="absolute bottom-6 left-1/2 -translate-x-1/2"><Spinner className="text-white/70" /></div>}
      {live && (
        <button aria-label="Play Live Photo" aria-pressed={playLive}
          className={cx('absolute left-4 top-4 flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium', playLive ? 'bg-white/90 text-black' : 'bg-black/60 text-white hover:bg-black/80')}
          onMouseEnter={() => setPlayLive(true)}
          onClick={(e) => { e.stopPropagation(); setPlayLive(true) }}>
          <Radio className="size-3.5" />LIVE
        </button>
      )}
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

function InfoPanel({ a, loading, onClose, onSaved }: { a?: AssetDetail; loading: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [desc, setDesc] = useState(a?.description ?? '')
  const [editDate, setEditDate] = useState(false)
  useEffect(() => { setDesc(a?.description ?? '') }, [a?.id, a?.description])
  const save = async (body: { description?: string | null; takenAt?: string }) => {
    if (!a) return
    try { await ok(api.PATCH('/api/assets/{id}', { params: { path: { id: a.id } }, body })); onSaved() } catch (e) { toast(errMsg(e), 'error') }
  }
  const exposure = a && [a.fNumber && `ƒ/${a.fNumber}`, a.exposureTime && `${a.exposureTime}s`, a.focalLength && `${a.focalLength}mm`, a.iso && `ISO ${a.iso}`].filter(Boolean).join('  ·  ')
  const mp = a?.width && a?.height ? ((a.width * a.height) / 1e6).toFixed(1) + 'MP' : null
  const mine = a?.owned !== false
  const place = a && [a.city, a.state, a.country].filter(Boolean).join(', ')
  return (
    <aside className="absolute inset-0 z-10 w-full overflow-y-auto bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100 sm:relative sm:w-96 sm:shrink-0">
      <div className="flex items-center gap-2 p-3">
        <button onClick={onClose} aria-label="Close info" className="rounded-full p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800"><X className="size-5" /></button>
        <h2 className="text-lg font-medium">Info</h2>
      </div>
      {loading || !a ? <div className="flex justify-center p-8"><Spinner /></div> : (
        <div className="px-5 pb-8">
          {mine ? (
            <textarea value={desc} onChange={(e) => setDesc(e.target.value)} onBlur={() => desc !== (a.description ?? '') && save({ description: desc || null })}
              placeholder="Add a description" rows={2} className="mb-2 w-full resize-none border-b border-zinc-300 bg-transparent py-2 text-sm outline-none focus:border-brand-500 dark:border-zinc-700" />
          ) : a.description ? <p className="mb-2 py-2 text-sm">{a.description}</p> : null}
          <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">Details</div>
          <Row icon={Calendar}>
            {editDate && mine ? (
              <input type="datetime-local" step={1} defaultValue={a.takenAt.slice(0, 19)} autoFocus className="input"
                onBlur={(e) => { setEditDate(false); const v = e.target.value; if (v && v !== a.takenAt.slice(0, 19)) save({ takenAt: v.length === 16 ? v + ':00' : v }) }} />
            ) : (
              <button className={cx('text-left', mine && 'hover:underline')} title={mine ? 'Edit date' : undefined} disabled={!mine} onClick={() => setEditDate(true)}>
                <div>{localDateTime(a.takenAt)}</div>
                {a.tzOffsetMin != null && <div className="text-xs text-zinc-500">GMT{a.tzOffsetMin >= 0 ? '+' : '-'}{String(Math.floor(Math.abs(a.tzOffsetMin) / 60)).padStart(2, '0')}:{String(Math.abs(a.tzOffsetMin) % 60).padStart(2, '0')}</div>}
              </button>
            )}
          </Row>
          {!mine && a.ownerName && <Row icon={User}><div>Shared by {a.ownerName}</div><div className="text-xs text-zinc-500">You can view and download this, but only {a.ownerName} can change it.</div></Row>}
          {a.edits && (
            <Row icon={Pencil}>
              <div>Edited</div>
              <div className="text-xs text-zinc-500">The original file is kept unchanged. <a href={editedUrl(a.id)} download className="text-brand-600 hover:underline dark:text-brand-400">Download edited copy</a></div>
            </Row>
          )}
          <Row icon={FileImage}>
            <div className="break-all">{a.originalFilename}</div>
            <div className="text-xs text-zinc-500">{[mp, a.width && a.height && `${a.width} × ${a.height}`, bytes(a.sizeBytes)].filter(Boolean).join('  ·  ')}</div>
          </Row>
          {(a.cameraMake || a.cameraModel) && (
            <Row icon={Camera}>
              <div>{[a.cameraMake, a.cameraModel].filter(Boolean).join(' ')}</div>
              {a.lensModel && <div className="text-xs text-zinc-500">{a.lensModel}</div>}
              {exposure && <div className="text-xs text-zinc-500">{exposure}</div>}
            </Row>
          )}
          {a.latitude != null && a.longitude != null && (
            <Row icon={MapPin}>
              {place && <div>{place}</div>}
              <a className="text-brand-600 hover:underline dark:text-brand-400" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${a.latitude}&mlon=${a.longitude}#map=15/${a.latitude}/${a.longitude}`}>
                <span className={cx(place && 'text-xs')}>{a.latitude.toFixed(5)}, {a.longitude.toFixed(5)}</span>
              </a>
              {!place && <div className="text-xs text-zinc-500">Opens OpenStreetMap</div>}
            </Row>
          )}
          {mine && <AssetPeople assetId={a.id} onChanged={onSaved} />}
          {a.albums.length > 0 && (
            <Row icon={Images}>
              {a.albums.map((al) => <Link key={al.id} to={`/albums/${al.id}`} className="block text-brand-600 hover:underline dark:text-brand-400">{al.title || 'Untitled album'}</Link>)}
            </Row>
          )}
        </div>
      )}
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

function Row({ icon: I, children }: { icon: typeof X; children: React.ReactNode }) {
  return <div className="flex gap-4 py-3"><I className="mt-0.5 size-5 shrink-0 text-zinc-400" /><div className="min-w-0 flex-1 text-sm">{children}</div></div>
}
