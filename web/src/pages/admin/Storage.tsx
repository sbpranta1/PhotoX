import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRightLeft, CheckCircle2, ChevronRight, Combine, Folder, FolderPlus, HardDrive, Pencil, Plus, Star, Trash2, XCircle } from 'lucide-react'
import { api, ok, type S } from '../../api/client'
import { bytes, num, pct } from '../../lib/format'
import { errMsg, useToast } from '../../lib/toast'
import { Badge, Button, confirm, Field, Input, Modal, PageSpinner, Progress, Section, Spinner, Switch } from '../../components/ui'

type Raid = { name: string; state: string; level: string | null; devices: { name: string; role: number; failed: boolean }[]; totalDevices: number | null; activeDevices: number | null; map: string | null; healthy: boolean; operation: { kind: string; percent: number; finish: string | null } | null }
type Blk = { name: string; size: number | string; type: string; fstype?: string | null; mountpoint?: string | null; model?: string | null; serial?: string | null; tran?: string | null; rota?: boolean | string | null; label?: string | null; children?: Blk[] }

export function AdminStorage() {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['admin', 'storage'], queryFn: () => ok(api.GET('/api/admin/storage')), refetchInterval: (x) => ([x.state.data?.move?.status, x.state.data?.dedup.job?.status].some((st) => st === 'queued' || st === 'running') ? 2000 : 15_000) })
  const [adding, setAdding] = useState(false)
  const [moving, setMoving] = useState(false)
  const [renaming, setRenaming] = useState<S['StorageLocation'] | null>(null)
  const reload = () => qc.invalidateQueries({ queryKey: ['admin', 'storage'] })
  if (q.isPending) return <PageSpinner />
  if (q.isError) return <div className="text-sm text-red-600">{q.error.message}</div>
  const d = q.data
  const raid = d.raid as { available: boolean; arrays: Raid[] }
  const move = d.move
  const moveActive = !!move && ['queued', 'running'].includes(move.status)
  const mp = (move?.progress ?? {}) as { done?: number; total?: number; bytesDone?: number; bytesTotal?: number; from?: string; to?: string }

  const makeDefault = async (l: S['StorageLocation']) => {
    try { await ok(api.PATCH('/api/admin/storage/locations/{id}', { params: { path: { id: l.id } }, body: { isDefault: true } as never })); toast(`New uploads now go to ${l.name}`); reload() } catch (e) { toast(errMsg(e), 'error') }
  }
  const remove = async (l: S['StorageLocation']) => {
    if (!(await confirm({ title: `Remove "${l.name}"?`, body: 'Only empty locations can be removed. Files on disk are not touched.', confirm: 'Remove', danger: true }))) return
    try { await ok(api.DELETE('/api/admin/storage/locations/{id}', { params: { path: { id: l.id } } })); reload() } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <>
      <Section title="Storage locations" description="Folders where originals and thumbnails are stored. Mount a drive on the server (e.g. your RAID at /srv/photox), then add a folder on it here. New uploads go to the default location."
        actions={<><Button onClick={() => setMoving(true)} disabled={d.locations.length < 2 || moveActive}><ArrowRightLeft className="size-4" />Move library</Button><Button variant="primary" onClick={() => setAdding(true)}><Plus className="size-4" />Add location</Button></>}>
        {moveActive || (move && move.status === 'failed') ? (
          <div className="mb-4 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="font-medium">{move!.status === 'failed' ? 'Library move failed' : 'Moving library…'}</span>
              <span className="text-zinc-500">{num(mp.done ?? 0)} / {num(mp.total ?? 0)} files · {bytes(mp.bytesDone ?? 0)} / {bytes(mp.bytesTotal ?? 0)}</span>
            </div>
            <Progress value={pct(mp.bytesDone ?? mp.done ?? 0, mp.bytesTotal ?? mp.total ?? 0)} tone={move!.status === 'failed' ? 'red' : 'brand'} />
            <div className="mt-2 truncate text-xs text-zinc-500">{mp.from} → {mp.to}</div>
            {move!.error && <div className="mt-2 text-xs text-red-600">{move!.error}</div>}
            <p className="mt-2 text-xs text-zinc-500">Every file is copied, verified, and only then switched over. Photos stay viewable during the move.</p>
          </div>
        ) : null}
        <div className="space-y-3">
          {d.locations.map((l) => {
            const used = pct((l.disk?.usedBytes ?? 0), (l.disk?.totalBytes ?? 0))
            return (
              <div key={l.id} className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
                <div className="flex flex-wrap items-center gap-2">
                  <HardDrive className="size-5 text-zinc-400" />
                  <span className="font-medium">{l.name}</span>
                  {l.isDefault && <Badge tone="blue">Default for uploads</Badge>}
                  {l.online ? <Badge tone="green">Online</Badge> : <Badge tone="red">Offline</Badge>}
                  {l.online && !l.writable && <Badge tone="amber">Read-only</Badge>}
                  <div className="flex-1" />
                  {!l.isDefault && l.online && l.writable && <Button size="sm" variant="ghost" onClick={() => makeDefault(l)}><Star className="size-4" />Make default</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setRenaming(l)}><Pencil className="size-4" />Rename</Button>
                  {!l.isDefault && <Button size="sm" variant="ghost" onClick={() => remove(l)}><Trash2 className="size-4" /></Button>}
                </div>
                <div className="mt-1 font-mono text-xs text-zinc-500">{l.path}</div>
                <div className="mt-3 flex items-center gap-3">
                  <Progress value={used} tone={used > 90 ? 'red' : used > 75 ? 'amber' : 'brand'} />
                  <span className="shrink-0 text-xs text-zinc-500">{bytes((l.disk?.freeBytes ?? 0))} free of {bytes((l.disk?.totalBytes ?? 0))}</span>
                </div>
                <div className="mt-1 text-xs text-zinc-500">PhotoX uses {bytes(l.bytes)} here ({num(l.assetCount)} files)</div>
              </div>
            )
          })}
        </div>
      </Section>

      <DedupCard d={d.dedup} onDone={reload} />

      <Section title="RAID health" description="Linux software RAID (mdadm), read from /proc/mdstat.">
        {!raid.available ? <p className="text-sm text-zinc-500">No mdadm RAID detected. If your drives use hardware RAID, ZFS or Btrfs, check them with their own tools.</p> : (
          <div className="grid gap-3 md:grid-cols-2">
            {raid.arrays.map((a) => (
              <div key={a.name} className={`rounded-xl border p-4 ${a.healthy ? 'border-zinc-200 dark:border-zinc-800' : 'border-red-300 bg-red-50 dark:border-red-500/30 dark:bg-red-500/10'}`}>
                <div className="flex items-center gap-2">
                  {a.healthy ? <CheckCircle2 className="size-5 text-emerald-500" /> : <XCircle className="size-5 text-red-500" />}
                  <span className="font-medium">/dev/{a.name}</span><Badge>{a.level ?? 'unknown'}</Badge><Badge tone={a.healthy ? 'green' : 'red'}>{a.state}</Badge>
                </div>
                <div className="mt-2 text-sm">{a.activeDevices ?? '?'} of {a.totalDevices ?? '?'} drives active {a.map && <span className="font-mono text-xs text-zinc-500">[{a.map}]</span>}</div>
                <div className="mt-2 flex flex-wrap gap-1">{a.devices.map((dv) => <Badge key={dv.name} tone={dv.failed ? 'red' : 'zinc'}>{dv.name}{dv.failed ? ' (failed)' : ''}</Badge>)}</div>
                {a.operation && (
                  <div className="mt-3"><div className="mb-1 text-xs text-zinc-500">{a.operation.kind} {a.operation.percent}%{a.operation.finish ? ` · about ${a.operation.finish} left` : ''}</div><Progress value={a.operation.percent} tone="amber" /></div>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Mounted filesystems">
        <div className="-mx-5 overflow-x-auto">
          <table className="table min-w-[640px]">
            <thead><tr><th className="pl-5">Mount point</th><th>Device</th><th>Type</th><th>Usage</th><th className="pr-5">Free</th></tr></thead>
            <tbody>
              {d.mounts.map((m) => (
                <tr key={m.mountPoint}>
                  <td className="pl-5 font-mono text-xs">{m.mountPoint} {m.readOnly && <Badge tone="amber">ro</Badge>}</td>
                  <td className="font-mono text-xs text-zinc-500">{m.device}</td>
                  <td className="text-xs">{m.fsType}</td>
                  <td className="w-48"><Progress value={pct(m.totalBytes - m.freeBytes, m.totalBytes)} className="h-1.5" /></td>
                  <td className="pr-5 text-xs text-zinc-500">{bytes(m.freeBytes)} / {bytes(m.totalBytes)}</td>
                </tr>
              ))}
              {d.mounts.length === 0 && <tr><td colSpan={5} className="pl-5 text-sm text-zinc-500">Mount information is only available on Linux.</td></tr>}
            </tbody>
          </table>
        </div>
      </Section>

      {(d.blockDevices as Blk[]).length > 0 && (
        <Section title="Physical drives" description="From lsblk. To use a new drive: partition, format (e.g. ext4), add it to /etc/fstab so it mounts at boot, then add a folder on it as a location.">
          <div className="space-y-2 text-sm">{(d.blockDevices as Blk[]).map((b) => <BlkRow key={b.name} b={b} depth={0} />)}</div>
        </Section>
      )}

      <AddLocation open={adding} onClose={() => setAdding(false)} onDone={reload} />
      {moving && <MoveLibrary locations={d.locations} onClose={() => setMoving(false)} onDone={reload} />}
      {renaming && <Rename l={renaming} onClose={() => setRenaming(null)} onDone={reload} />}
    </>
  )
}

/** Identical files stored once: how much that saves, and a button to merge any copies still stored twice. */
function DedupCard({ d, onDone }: { d: S['StorageOverview']['dedup']; onDone: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const job = d.job
  const active = !!job && (job.status === 'queued' || job.status === 'running')
  const p = (job?.progress ?? {}) as { done?: number; total?: number; merged?: number; freedBytes?: number; finished?: boolean }
  const run = async () => {
    setBusy(true)
    try { await ok(api.POST('/api/admin/storage/dedupe')); toast('Merging identical files in the background'); onDone() } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Section title="Saved by deduplication" description="When the same file is uploaded more than once (for example by both people in a Duo), the server keeps one copy and every item points at it. Near-duplicates (resized or re-saved copies) are never merged automatically; review those under Duplicates."
      actions={<Button onClick={run} loading={busy || active} disabled={active}><Combine className="size-4" />Merge identical files</Button>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl bg-zinc-50 p-4 dark:bg-zinc-900"><div className="text-2xl font-semibold">{bytes(d.savedBytes)}</div><div className="text-sm text-zinc-500">disk space saved</div></div>
        <div className="rounded-xl bg-zinc-50 p-4 dark:bg-zinc-900"><div className="text-2xl font-semibold">{num(d.sharedFiles)}</div><div className="text-sm text-zinc-500">files shared by more than one item</div></div>
        <div className="rounded-xl bg-zinc-50 p-4 dark:bg-zinc-900"><div className="text-2xl font-semibold">{num(d.pendingGroups)}</div><div className="text-sm text-zinc-500">identical files still stored twice</div></div>
      </div>
      {active && (
        <div className="mt-4 space-y-2 text-sm">
          <div>Merging… {p.total ? `${num(p.done ?? 0)} of ${num(p.total)}` : ''}</div>
          <Progress value={pct(p.done ?? 0, p.total ?? 0)} />
        </div>
      )}
      {job && !active && job.status === 'done' && p.finished && <p className="mt-3 text-sm text-zinc-500">Last run merged {num(p.merged ?? 0)} file{p.merged === 1 ? '' : 's'} and freed {bytes(p.freedBytes ?? 0)}.</p>}
      {job?.status === 'failed' && <p className="mt-3 text-sm text-red-600">Last run failed: {job.error}</p>}
    </Section>
  )
}

function BlkRow({ b, depth }: { b: Blk; depth: number }) {
  const rota = b.rota === true || b.rota === '1'
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" style={{ paddingLeft: depth * 20 }}>
        {depth > 0 && <ChevronRight className="size-3.5 text-zinc-400" />}
        <span className="font-mono text-xs">{b.name}</span>
        <Badge>{b.type}</Badge>
        <span className="text-xs">{bytes(Number(b.size))}</span>
        {b.model && <span className="text-xs text-zinc-500">{b.model.trim()}</span>}
        {b.type === 'disk' && <Badge tone="blue">{rota ? 'HDD' : 'SSD'}{b.tran ? ` · ${b.tran}` : ''}</Badge>}
        {b.fstype && <span className="text-xs text-zinc-500">{b.fstype}{b.label ? ` "${b.label}"` : ''}</span>}
        {b.mountpoint && <span className="font-mono text-xs text-emerald-600 dark:text-emerald-400">→ {b.mountpoint}</span>}
      </div>
      {b.children?.map((c) => <BlkRow key={c.name} b={c} depth={depth + 1} />)}
    </>
  )
}

function FolderPicker({ value, onChange }: { value: string; onChange: (p: string) => void }) {
  const [path, setPath] = useState(value || '/')
  const q = useQuery({ queryKey: ['admin', 'browse', path], queryFn: () => ok(api.GET('/api/admin/storage/browse', { params: { query: { path } } })), retry: false })
  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <Folder className="size-4 text-zinc-400" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{q.data?.path ?? path}</span>
        <Button size="sm" type="button" variant="subtle" onClick={() => onChange(q.data?.path ?? path)}>Use this folder</Button>
      </div>
      <div className="max-h-56 overflow-y-auto py-1 text-sm">
        {q.isPending && <div className="flex justify-center py-4"><Spinner /></div>}
        {q.isError && <div className="px-3 py-2 text-xs text-red-600">{q.error.message}</div>}
        {q.data?.parent != null && <button type="button" className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => setPath(q.data!.parent!)}>..</button>}
        {q.data?.dirs.map((dname) => (
          <button type="button" key={dname} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => setPath(q.data!.path.replace(/[\\/]$/, '') + '/' + dname)}>
            <Folder className="size-4 text-brand-500" />{dname}
          </button>
        ))}
        {q.data && q.data.dirs.length === 0 && <div className="px-3 py-2 text-xs text-zinc-500">No sub-folders.</div>}
      </div>
    </div>
  )
}

function AddLocation({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ name: '', path: '', create: true, makeDefault: false })
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try { await ok(api.POST('/api/admin/storage/locations', { body: f })); toast('Location added'); onDone(); onClose(); setF({ name: '', path: '', create: true, makeDefault: false }) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Add storage location" wide>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name"><Input required autoFocus placeholder="RAID1 SSDs" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Folder on the server" hint="Absolute path as seen by PhotoX. In Docker this is the path inside the container (e.g. /data/library2), so mount the drive into the container first.">
          <Input required className="font-mono" placeholder="/srv/photox" value={f.path} onChange={(e) => setF({ ...f, path: e.target.value })} />
        </Field>
        <FolderPicker value={f.path} onChange={(p) => setF({ ...f, path: p })} />
        <Switch checked={f.create} onChange={(v) => setF({ ...f, create: v })} label="Create the folder if it doesn't exist" />
        <Switch checked={f.makeDefault} onChange={(v) => setF({ ...f, makeDefault: v })} label="Use for new uploads" description="Existing photos stay where they are. Use Move library to move them." />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}><FolderPlus className="size-4" />Add</Button></div>
      </form>
    </Modal>
  )
}

function MoveLibrary({ locations, onClose, onDone }: { locations: S['StorageLocation'][]; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const src = locations.find((l) => l.isDefault) ?? locations[0]!
  const [f, setF] = useState({ fromId: src.id, toId: locations.find((l) => l.id !== src.id)?.id ?? '', deleteSource: true, makeDefault: true })
  const [busy, setBusy] = useState(false)
  const from = locations.find((l) => l.id === f.fromId), to = locations.find((l) => l.id === f.toId)
  const fits = !!from && !!to && (to.disk?.freeBytes ?? 0) > from.bytes * 1.05
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!(await confirm({ title: 'Move library?', body: <>Copy {bytes(from?.bytes)} from <b>{from?.name}</b> to <b>{to?.name}</b>{f.deleteSource ? ', then delete the originals from the source after each file is verified' : ''}.</>, confirm: 'Start move' }))) return
    setBusy(true)
    try { await ok(api.POST('/api/admin/storage/move', { body: f })); toast('Move started'); onDone(); onClose() } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title="Move library to another drive">
      <form onSubmit={submit} className="space-y-4">
        <Field label="From"><select className="input" value={f.fromId} onChange={(e) => setF({ ...f, fromId: e.target.value })}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({bytes(l.bytes)} used)</option>)}</select></Field>
        <Field label="To"><select className="input" value={f.toId} onChange={(e) => setF({ ...f, toId: e.target.value })}>{locations.filter((l) => l.id !== f.fromId).map((l) => <option key={l.id} value={l.id}>{l.name} ({bytes((l.disk?.freeBytes ?? 0))} free)</option>)}</select></Field>
        {!fits && to && <p className="text-sm text-red-600">Not enough free space on {to.name}.</p>}
        <Switch checked={f.deleteSource} onChange={(v) => setF({ ...f, deleteSource: v })} label="Delete from source after copying" description="Each file is checksummed on the destination before the source copy is removed." />
        <Switch checked={f.makeDefault} onChange={(v) => setF({ ...f, makeDefault: v })} label="Make destination the default for new uploads" />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!fits}>Start move</Button></div>
      </form>
    </Modal>
  )
}

function Rename({ l, onClose, onDone }: { l: S['StorageLocation']; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [name, setName] = useState(l.name)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    try { await ok(api.PATCH('/api/admin/storage/locations/{id}', { params: { path: { id: l.id } }, body: { name } as never })); onDone(); onClose() } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <Modal open onClose={onClose} title="Rename location">
      <form onSubmit={submit} className="space-y-4">
        <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button></div>
      </form>
    </Modal>
  )
}
