import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Images } from 'lucide-react'
import { api, ok, thumbUrl } from '../api/client'
import { useToast, errMsg } from '../lib/toast'
import { Button, Input, Modal, Spinner } from './ui'

/** "Add to album" dialog: pick an existing album or create a new one with the selected photos. */
export function AlbumPicker({ ids, open, onClose, onDone }: { ids: string[]; open: boolean; onClose: () => void; onDone?: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const albums = useQuery({ queryKey: ['albums'], queryFn: () => ok(api.GET('/api/albums')), enabled: open, select: (l) => l.filter((a) => a.role !== 'viewer') })
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const finish = (msg: string) => { qc.invalidateQueries({ queryKey: ['albums'] }); qc.invalidateQueries({ queryKey: ['timeline'] }); toast(msg); onDone?.(); onClose() }

  const create = async () => {
    setBusy(true)
    try {
      const a = await ok(api.POST('/api/albums', { body: { title: title.trim() || 'Untitled album', assetIds: ids } }))
      finish(`Created "${a.title}" with ${ids.length} item${ids.length === 1 ? '' : 's'}`)
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const addTo = async (id: string, name: string) => {
    setBusy(true)
    try {
      await ok(api.POST('/api/albums/{id}/assets', { params: { path: { id } }, body: { ids } }))
      finish(`Added to "${name}"`)
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Add to album">
      <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); create() }}>
        <Input autoFocus placeholder="New album name" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Button type="submit" variant="primary" loading={busy}><Plus className="size-4" />Create</Button>
      </form>
      {albums.isPending ? <div className="flex justify-center py-6"><Spinner /></div> : (
        <div className="-mx-2 max-h-80 space-y-1 overflow-y-auto">
          {albums.data?.length === 0 && <p className="px-2 py-4 text-sm text-zinc-500">No albums yet.</p>}
          {albums.data?.map((a) => (
            <button key={a.id} disabled={busy} onClick={() => addTo(a.id, a.title)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-200 dark:bg-zinc-800">
                {a.coverAssetId ? <img src={thumbUrl(a.coverAssetId)} alt="" className="size-full object-cover" /> : <Images className="size-5 text-zinc-400" />}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{a.title || 'Untitled album'}</span>
                <span className="text-xs text-zinc-500">{a.assetCount} items{a.role !== 'owner' && ` · ${a.ownerName}'s album`}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </Modal>
  )
}
