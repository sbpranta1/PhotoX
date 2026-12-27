import { useState } from 'react'
import { useNavigate } from 'react-router'
import { Archive, ArchiveRestore, Download, Heart, HeartOff, ImageMinus, ImagePlus, Link2, Lock, LockOpen, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { api, ApiError, downloadZip, ok, originalUrl, type TimelineAsset } from '../api/client'
import { useAuth } from '../lib/auth'
import { useToast, errMsg } from '../lib/toast'
import { AlbumPicker } from './AlbumPicker'
import { ShareDialog } from './ShareDialog'
import { confirm, cx } from './ui'
import type { View } from './Timeline'

export type Action = 'favorite' | 'unfavorite' | 'archive' | 'unarchive' | 'trash' | 'restore' | 'delete' | 'lock' | 'unlock'
const inverse: Partial<Record<Action, Action>> = { trash: 'restore', archive: 'unarchive', unarchive: 'archive', favorite: 'unfavorite', unfavorite: 'favorite' }

export async function bulk(ids: string[], action: Action) {
  return ok(api.POST('/api/assets/bulk', { body: { ids, action } }))
}

/** Copy your Duo partner's items into your own library (no extra disk space: the file is shared). */
export async function saveFromPartner(ids: string[]) {
  return ok(api.POST('/api/duo/save', { body: { ids } }))
}

export const lockBody = 'They are hidden from Photos, albums, search, memories and share links, and only open with your PIN on this device.'

export function SelectionBar({ view, albumId, ids, items, onClear, onDone }: { view: View; albumId?: string; ids: string[]; items: TimelineAsset[]; onClear: () => void; onDone: () => void }) {
  const toast = useToast()
  const nav = useNavigate()
  const me = useAuth().user?.id
  const [picker, setPicker] = useState(false)
  const [share, setShare] = useState(false)
  const selected = new Set(ids)
  const chosen = items.filter((a) => selected.has(a.id))
  // Items someone else owns (a Duo partner's, or another album member's) are read-only for you.
  // A partner's can be saved into your own library.
  const foreign = new Set(chosen.filter((a) => a.ownerId && me && a.ownerId !== me).map((a) => a.id))
  const partnerIds = view === 'album' ? [] : [...foreign]
  const mineIds = ids.filter((id) => !foreign.has(id))
  const allFav = chosen.filter((a) => !foreign.has(a.id)).every((a) => a.isFavorite)
  const plural = (k: number) => `${k} item${k === 1 ? '' : 's'}`

  const run = async (action: Action, msg: string) => {
    const target = mineIds
    if (action === 'delete' && !(await confirm({ title: `Delete ${plural(target.length)} forever?`, body: 'They will be removed from this server. This cannot be undone (unless you have a backup).', confirm: 'Delete forever', danger: true }))) return
    if (action === 'lock' && !(await confirm({ title: `Move ${plural(target.length)} to the Locked folder?`, body: lockBody, confirm: 'Move' }))) return
    try {
      await bulk(target, action)
      onClear(); onDone()
      const inv = inverse[action]
      toast(msg, 'success', inv && action !== 'favorite' && action !== 'unfavorite' ? { label: 'Undo', run: () => bulk(target, inv).then(onDone) } : undefined)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NO_PIN') toast('Set up a Locked folder PIN first', 'error', { label: 'Set up', run: () => nav('/locked') })
      else toast(errMsg(e), 'error')
    }
  }
  const save = async () => {
    try {
      const r = await saveFromPartner(partnerIds)
      onClear(); onDone()
      toast(`Saved ${plural(r.saved.length)} to your library`, 'success')
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const removeFromAlbum = async () => {
    try {
      await ok(api.POST('/api/albums/{id}/assets/remove', { params: { path: { id: albumId! } }, body: { ids } }))
      onClear(); onDone(); toast('Removed from album')
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const download = () => {
    if (ids.length === 1) { const a = document.createElement('a'); a.href = originalUrl(ids[0]!, true); a.click() } else downloadZip(ids)
  }
  const n = ids.length, m = mineIds.length
  const Btn = ({ icon: I, label, onClick, danger }: { icon: typeof X; label: string; onClick: () => void; danger?: boolean }) => (
    <button title={label} aria-label={label} onClick={onClick} className={cx('flex size-10 items-center justify-center rounded-full transition hover:bg-black/10 dark:hover:bg-white/10', danger && 'text-red-600 dark:text-red-400')}><I className="size-5" /></button>
  )
  return (
    <>
      <div className="fixed inset-x-0 top-0 z-50 flex h-16 items-center gap-2 border-b border-zinc-200 bg-white px-2 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 sm:px-4">
        <Btn icon={X} label="Clear selection" onClick={onClear} />
        <span className="min-w-0 flex-1 truncate text-base font-medium">
          {n} selected
          {foreign.size > 0 && <span className="ml-2 hidden text-sm font-normal text-zinc-500 sm:inline">({foreign.size} {view === 'album' ? 'added by others' : 'from your partner'})</span>}
        </span>
        {view === 'trash' ? (
          <>
            <Btn icon={RotateCcw} label="Restore" onClick={() => run('restore', `Restored ${plural(m)}`)} />
            <Btn icon={Trash2} label="Delete forever" danger onClick={() => run('delete', `Deleted ${plural(m)}`)} />
          </>
        ) : view === 'locked' ? (
          <>
            <Btn icon={Download} label="Download" onClick={download} />
            <Btn icon={LockOpen} label="Move out of Locked folder" onClick={() => run('unlock', `Moved ${plural(m)} back to Photos`)} />
            <Btn icon={Trash2} label="Delete forever" danger onClick={() => run('delete', `Deleted ${plural(m)}`)} />
          </>
        ) : (
          <>
            {partnerIds.length > 0 && <Btn icon={ImagePlus} label={`Save ${plural(partnerIds.length)} to my library`} onClick={save} />}
            {m > 0 && (
              <>
                <Btn icon={allFav ? HeartOff : Heart} label={allFav ? 'Remove from favorites' : 'Add to favorites'} onClick={() => run(allFav ? 'unfavorite' : 'favorite', allFav ? 'Removed from favorites' : 'Added to favorites')} />
                <Btn icon={Plus} label="Add to album" onClick={() => setPicker(true)} />
                <Btn icon={Link2} label="Share by link" onClick={() => setShare(true)} />
              </>
            )}
            <Btn icon={Download} label="Download" onClick={download} />
            {view === 'album' && <Btn icon={ImageMinus} label="Remove from album" onClick={removeFromAlbum} />}
            {m > 0 && (
              <>
                {view === 'archive'
                  ? <Btn icon={ArchiveRestore} label="Unarchive" onClick={() => run('unarchive', 'Moved back to Photos')} />
                  : <Btn icon={Archive} label="Archive" onClick={() => run('archive', `Archived ${plural(m)}`)} />}
                <Btn icon={Lock} label="Move to Locked folder" onClick={() => run('lock', `Moved ${plural(m)} to the Locked folder`)} />
                <Btn icon={Trash2} label="Move to trash" onClick={() => run('trash', `Moved ${plural(m)} to trash`)} />
              </>
            )}
          </>
        )}
      </div>
      <AlbumPicker ids={mineIds} open={picker} onClose={() => setPicker(false)} onDone={onClear} />
      {share && <ShareDialog open onClose={() => setShare(false)} assetIds={mineIds} />}
    </>
  )
}
