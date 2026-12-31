import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Cpu, Gauge, MemoryStick, MonitorPlay } from 'lucide-react'
import { api, ok, type S } from '../../api/client'
import { bytes } from '../../lib/format'
import { Badge, Progress, Section, cx } from '../../components/ui'

type M = S['AdminMetrics']
const SAMPLES = 60
const tone = (p: number): 'red' | 'amber' | 'brand' => (p >= 90 ? 'red' : p >= 70 ? 'amber' : 'brand')
const fmt = (p: number | null | undefined) => (p == null ? '–' : `${Math.round(p)}%`)

/** Keeps the last SAMPLES values per key so the sparklines survive re-renders. */
function useHistory(m: M | undefined) {
  const [h, setH] = useState<Record<string, number[]>>({})
  const last = useRef<string>('')
  useEffect(() => {
    if (!m || m.at === last.current) return
    last.current = m.at
    const add: Record<string, number> = { cpu: m.cpu.percent, mem: m.memory.percent }
    for (const g of m.gpus) {
      if (g.percent != null) add[`gpu:${g.id}`] = g.percent
      if (g.encoderPercent != null) add[`enc:${g.id}`] = g.encoderPercent
    }
    setH((prev) => {
      const next: Record<string, number[]> = {}
      for (const [k, v] of Object.entries(add)) next[k] = [...(prev[k] ?? []), v].slice(-SAMPLES)
      return next
    })
  }, [m])
  return h
}

function Spark({ data, className }: { data: number[] | undefined; className?: string }) {
  const d = data ?? []
  if (d.length < 2) return <div className={cx('h-10', className)} />
  const pts = d.map((v, i) => `${((i + SAMPLES - d.length) / (SAMPLES - 1)) * 100},${40 - (Math.max(0, Math.min(100, v)) / 100) * 38 - 1}`).join(' ')
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" className={cx('h-10 w-full text-brand-500', className)} aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  )
}

function Meter({ label, value, sub, icon, history }: { label: string; value: number | null; sub?: string; icon: ReactNode; history?: number[] }) {
  return (
    <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="flex items-center justify-between text-sm text-zinc-500 dark:text-zinc-400"><span className="flex items-center gap-1.5">{icon}{label}</span><span className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">{fmt(value)}</span></div>
      <Spark data={history} className="my-1" />
      <Progress value={value ?? 0} tone={tone(value ?? 0)} />
      {sub && <div className="mt-1.5 truncate text-xs text-zinc-500" title={sub}>{sub}</div>}
    </div>
  )
}

export function LiveUsage() {
  const q = useQuery({
    queryKey: ['admin', 'metrics'], queryFn: () => ok(api.GET('/api/admin/metrics')),
    refetchInterval: 2000, refetchIntervalInBackground: false, staleTime: 0, gcTime: 0,
  })
  const m = q.data
  const h = useHistory(m)
  return (
    <Section title="Live usage" description="Refreshes every 2 seconds while this page is open.">
      {q.isError && <p className="text-sm text-red-600">{q.error.message}</p>}
      {!m ? (!q.isError && <p className="text-sm text-zinc-500">Loading…</p>) : (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            <Meter label="CPU" icon={<Cpu className="size-4" />} value={m.cpu.percent} history={h.cpu}
              sub={`${m.cpu.count} threads · load ${m.cpu.loadAvg.map((l) => l.toFixed(2)).join(' ')}${m.cpu.tempC != null ? ` · ${Math.round(m.cpu.tempC)}°C` : ''}`} />
            <Meter label="RAM" icon={<MemoryStick className="size-4" />} value={m.memory.percent} history={h.mem}
              sub={`${bytes(m.memory.usedBytes)} of ${bytes(m.memory.totalBytes)} · PhotoX ${bytes(m.memory.processRssBytes)}${m.memory.containerBytes != null ? ` · container ${bytes(m.memory.containerBytes)}` : ''}${m.memory.swapTotalBytes > 0 ? ` · swap ${bytes(m.memory.swapUsedBytes)} / ${bytes(m.memory.swapTotalBytes)}` : ''}`} />
            {m.gpus.map((g) => {
              const parts = [
                g.encoderPercent != null && `encode ${fmt(g.encoderPercent)}`,
                g.decoderPercent != null && `decode ${fmt(g.decoderPercent)}`,
                g.memoryTotalBytes != null && `VRAM ${bytes(g.memoryUsedBytes ?? 0)} / ${bytes(g.memoryTotalBytes)}`,
                g.tempC != null && `${Math.round(g.tempC)}°C`,
                g.powerW != null && `${Math.round(g.powerW)} W`,
              ].filter(Boolean)
              return <Meter key={g.id} label={g.name} icon={<Gauge className="size-4" />} value={g.percent} history={h[`gpu:${g.id}`]} sub={parts.join(' · ') || g.vendor} />
            })}
          </div>
          {m.gpus.length === 0 && <p className="text-xs text-zinc-500">No GPU visible to PhotoX. NVIDIA needs deploy/compose.nvidia.yml; AMD and Intel need /dev/dri passed into the container.</p>}
          <div>
            <div className="mb-1 text-xs font-medium text-zinc-500">CPU threads</div>
            <div className="flex h-12 items-end gap-0.5">
              {m.cpu.cores.map((c, i) => (
                <div key={i} title={`Thread ${i}: ${Math.round(c)}%`} className="flex flex-1 flex-col justify-end rounded bg-zinc-100 dark:bg-zinc-800" style={{ height: '100%' }}>
                  <div className={cx('rounded transition-all', c >= 90 ? 'bg-red-500' : c >= 70 ? 'bg-amber-500' : 'bg-brand-500')} style={{ height: `${Math.max(2, c)}%` }} />
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-zinc-500"><MonitorPlay className="size-3.5" />Videos converting for viewers</div>
            {m.streams.length === 0 ? <p className="text-sm text-zinc-500">None right now. Videos are only converted while someone is watching one that needs it.</p> : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-zinc-500"><tr><th className="py-1 font-normal">Video</th><th className="font-normal">Quality</th><th className="font-normal">Method</th><th className="font-normal">State</th><th className="font-normal">Progress</th></tr></thead>
                <tbody>
                  {m.streams.map((s) => (
                    <tr key={`${s.assetId}-${s.quality}`} className="border-t border-zinc-100 dark:border-zinc-800">
                      <td className="py-1 font-mono text-xs">{s.assetId.slice(0, 8)}</td>
                      <td>{s.quality}</td>
                      <td>{s.method ?? '–'}</td>
                      <td><Badge tone={s.state === 'converting' ? 'blue' : s.state === 'failed' ? 'red' : 'zinc'}>{s.state}</Badge></td>
                      <td className="text-xs text-zinc-500">segment {s.segment} / {s.segments}{s.idleSec > 5 ? ` · idle ${s.idleSec}s` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </Section>
  )
}
