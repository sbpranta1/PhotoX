import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Heart, Send, Trash2 } from 'lucide-react'
import { api, ok } from '../api/client'
import { ago } from '../lib/format'
import { useToast, errMsg } from '../lib/toast'
import { confirm, cx, Spinner } from './ui'

/** Comments and hearts on a shared album, or on one photo in it. `dark` styles it for the photo viewer. */
export function Activity({ albumId, assetId, isOwner, dark }: { albumId: string; assetId?: string; isOwner: boolean; dark?: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const key = ['albums', albumId, 'activity', assetId ?? null]
  const q = useQuery({ queryKey: key, queryFn: () => ok(api.GET('/api/albums/{id}/activity', { params: { path: { id: albumId }, query: { assetId } } })), refetchInterval: 30_000 })
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const d = q.data
  const comments = (d?.items ?? []).filter((x) => x.kind === 'comment' && (assetId ? x.assetId === assetId : true))
  const like = async () => {
    try { qc.setQueryData(key, await ok(api.PUT('/api/albums/{id}/like', { params: { path: { id: albumId } }, body: { liked: !d?.likedByMe, assetId } }))) } catch (e) { toast(errMsg(e), 'error') }
  }
  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = text.trim()
    if (!body) return
    setBusy(true)
    try { await ok(api.POST('/api/albums/{id}/activity', { params: { path: { id: albumId } }, body: { body, assetId } })); setText(''); qc.invalidateQueries({ queryKey: ['albums', albumId, 'activity'] }) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const del = async (id: string) => {
    if (!(await confirm({ title: 'Delete this comment?', confirm: 'Delete', danger: true }))) return
    try { await ok(api.DELETE('/api/albums/{id}/activity/{activityId}', { params: { path: { id: albumId, activityId: id } } })); qc.invalidateQueries({ queryKey: ['albums', albumId, 'activity'] }) } catch (e) { toast(errMsg(e), 'error') }
  }
  const muted = dark ? 'text-white/60' : 'text-zinc-500'
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 pb-3">
        <button onClick={like} disabled={!d} aria-pressed={d?.likedByMe} className={cx('inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition', dark ? 'hover:bg-white/10' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800', d?.likedByMe && 'text-red-500')}>
          <Heart className={cx('size-4', d?.likedByMe && 'fill-current')} />{d?.likes ? d.likes : ''} {d?.likedByMe ? 'Liked' : 'Like'}
        </button>
        <span className={cx('text-sm', muted)}>{comments.length} comment{comments.length === 1 ? '' : 's'}</span>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        {q.isPending && <Spinner />}
        {comments.map((c) => (
          <div key={c.id} className="group flex gap-3 text-sm">
            <span className={cx('flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold', dark ? 'bg-white/15' : 'bg-brand-100 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300')}>{c.user.name.slice(0, 1).toUpperCase()}</span>
            <div className="min-w-0 flex-1">
              <div><span className="font-medium">{c.mine ? 'You' : c.user.name}</span> <span className={cx('text-xs', muted)}>{ago(c.createdAt)}</span>{!assetId && c.assetId && <span className={cx('ml-1 text-xs', muted)}>· on a photo</span>}</div>
              <p className="whitespace-pre-wrap break-words">{c.body}</p>
            </div>
            {(c.mine || isOwner) && <button aria-label="Delete comment" onClick={() => del(c.id)} className={cx('self-start rounded-full p-1 opacity-0 transition group-hover:opacity-100 focus:opacity-100', muted)}><Trash2 className="size-4" /></button>}
          </div>
        ))}
      </div>
      <form onSubmit={send} className="mt-3 flex gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} placeholder={assetId ? 'Comment on this photo' : 'Say something about this album'}
          className={cx('input flex-1', dark && 'border-white/20 bg-white/10 text-white placeholder:text-white/50')} />
        <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className={cx('flex size-10 shrink-0 items-center justify-center rounded-full transition disabled:opacity-40', dark ? 'hover:bg-white/10' : 'text-brand-600 hover:bg-brand-50 dark:hover:bg-brand-500/10')}><Send className="size-5" /></button>
      </form>
    </div>
  )
}
