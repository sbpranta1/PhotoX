/**
 * Live CPU, memory and GPU usage for the admin dashboard. Reads Linux /proc and /sys (in Docker these show
 * the whole machine, not just the container) and nvidia-smi when an NVIDIA card is passed through.
 * Everything is best effort: a value that cannot be read is null instead of an error.
 */
import os from 'node:os'
import { readdir, readFile } from 'node:fs/promises'
import { runTool } from '../media/video'
import { streamStatus } from '../media/stream'

type CpuTimes = { idle: number; total: number }

const read = (p: string) => readFile(p, 'utf8').then((s) => s.trim()).catch(() => null)
const num = (s: string | null | undefined) => { const n = Number(s); return s != null && s !== '' && Number.isFinite(n) ? n : null }
const round1 = (n: number) => Math.round(n * 10) / 10

/** Per-core times, first entry is the total. */
async function cpuTimes(): Promise<CpuTimes[]> {
  const stat = await read('/proc/stat')
  if (stat) {
    const out: CpuTimes[] = []
    for (const line of stat.split('\n')) {
      if (!/^cpu\d*\s/.test(line)) continue
      const v = line.trim().split(/\s+/).slice(1).map(Number)
      // user nice system idle iowait irq softirq steal (guest time is already inside user)
      const idle = (v[3] ?? 0) + (v[4] ?? 0)
      const total = v.slice(0, 8).reduce((a, b) => a + (b || 0), 0)
      out.push({ idle, total })
    }
    if (out.length) return out
  }
  const cores = os.cpus().map((c) => ({ idle: c.times.idle, total: c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq }))
  return [cores.reduce((a, b) => ({ idle: a.idle + b.idle, total: a.total + b.total }), { idle: 0, total: 0 }), ...cores]
}

let prevCpu: CpuTimes[] | null = null
let prevCpuAt = 0
async function cpuPercent(): Promise<{ total: number; cores: number[] }> {
  // An old snapshot (nobody had the page open) would give the average since then, not the load now.
  let before = Date.now() - prevCpuAt < 10_000 ? prevCpu : null
  if (!before) { before = await cpuTimes(); await Bun.sleep(250) }
  const now = await cpuTimes()
  prevCpu = now
  prevCpuAt = Date.now()
  const pct = (a: CpuTimes | undefined, b: CpuTimes) => {
    if (!a) return 0
    const dt = b.total - a.total
    return dt > 0 ? round1(Math.min(100, Math.max(0, (1 - (b.idle - a.idle) / dt) * 100))) : 0
  }
  return { total: pct(before[0], now[0]!), cores: now.slice(1).map((c, i) => pct(before![i + 1], c)) }
}

async function memory() {
  const info = await read('/proc/meminfo')
  const kb = (k: string) => { const m = info?.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')); return m ? Number(m[1]) * 1024 : null }
  const total = kb('MemTotal') ?? os.totalmem()
  const available = kb('MemAvailable') ?? os.freemem()
  const swapTotal = kb('SwapTotal') ?? 0
  const swapFree = kb('SwapFree') ?? 0
  // cgroup v2 (Docker): what the PhotoX container itself uses, page cache included.
  const container = num(await read('/sys/fs/cgroup/memory.current'))
  return {
    totalBytes: total, availableBytes: available, usedBytes: total - available, percent: round1(((total - available) / total) * 100),
    swapTotalBytes: swapTotal, swapUsedBytes: swapTotal - swapFree, processRssBytes: process.memoryUsage.rss(), containerBytes: container,
  }
}

/** Ryzen (k10temp Tctl) or Intel (coretemp package) temperature. */
async function cpuTemp(): Promise<number | null> {
  const dirs = await readdir('/sys/class/hwmon').catch(() => [] as string[])
  for (const d of dirs) {
    const name = await read(`/sys/class/hwmon/${d}/name`)
    if (name === 'k10temp' || name === 'coretemp' || name === 'zenpower' || name === 'cpu_thermal') {
      const t = num(await read(`/sys/class/hwmon/${d}/temp1_input`))
      if (t != null) return round1(t / 1000)
    }
  }
  return null
}

export type GpuUsage = {
  id: string; name: string; vendor: string; source: 'nvidia-smi' | 'sysfs'
  percent: number | null; encoderPercent: number | null; decoderPercent: number | null
  memoryUsedBytes: number | null; memoryTotalBytes: number | null; tempC: number | null; powerW: number | null
}

let smiCache: { at: number; value: GpuUsage[] } | null = null
async function nvidiaGpus(): Promise<GpuUsage[]> {
  const smi = Bun.which('nvidia-smi')
  if (!smi) return []
  if (smiCache && Date.now() - smiCache.at < 1500) return smiCache.value
  const r = await runTool([smi, '--query-gpu=index,name,utilization.gpu,utilization.encoder,utilization.decoder,memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], 4000)
  const value: GpuUsage[] = []
  if (r.code === 0) {
    for (const line of r.stdout.split('\n')) {
      const f = line.split(',').map((x) => x.trim())
      if (f.length < 9) continue
      const n = (s: string | undefined) => num(s && !/N\/A|Not Supported/i.test(s) ? s : null)
      const mib = (s: string | undefined) => { const v = n(s); return v == null ? null : v * 1024 * 1024 }
      value.push({
        id: `nvidia:${f[0]}`, name: f[1]!, vendor: 'NVIDIA', source: 'nvidia-smi',
        percent: n(f[2]), encoderPercent: n(f[3]), decoderPercent: n(f[4]), memoryUsedBytes: mib(f[5]), memoryTotalBytes: mib(f[6]), tempC: n(f[7]), powerW: n(f[8]),
      })
    }
  }
  smiCache = { at: Date.now(), value }
  return value
}

const VENDORS: Record<string, string> = { '0x1002': 'AMD', '0x8086': 'Intel', '0x10de': 'NVIDIA' }

/** AMD (amdgpu) and Intel (i915/xe) cards from sysfs. NVIDIA is left to nvidia-smi. */
async function sysfsGpus(): Promise<GpuUsage[]> {
  const out: GpuUsage[] = []
  const cards = (await readdir('/sys/class/drm').catch(() => [] as string[])).filter((n) => /^card\d+$/.test(n)).sort()
  for (const card of cards) {
    const dev = `/sys/class/drm/${card}/device`
    const vendor = VENDORS[(await read(`${dev}/vendor`)) ?? ''] ?? null
    if (!vendor || vendor === 'NVIDIA') continue
    let busy = num(await read(`${dev}/gpu_busy_percent`))
    let tempC: number | null = null, powerW: number | null = null
    const hw = await readdir(`${dev}/hwmon`).catch(() => [] as string[])
    for (const h of hw) {
      const t = num(await read(`${dev}/hwmon/${h}/temp1_input`))
      if (t != null && tempC == null) tempC = round1(t / 1000)
      const p = num(await read(`${dev}/hwmon/${h}/power1_average`)) ?? num(await read(`${dev}/hwmon/${h}/power1_input`))
      if (p != null && powerW == null) powerW = round1(p / 1e6)
    }
    // Intel has no busy file; the current vs max clock is a rough stand-in that still shows work starting.
    if (busy == null && vendor === 'Intel') {
      const cur = num(await read(`/sys/class/drm/${card}/gt_act_freq_mhz`)), max = num(await read(`/sys/class/drm/${card}/gt_max_freq_mhz`))
      if (cur != null && max) busy = round1((cur / max) * 100)
    }
    const name = (await read(`${dev}/product_name`)) || `${vendor} graphics (${card})`
    out.push({
      id: `drm:${card}`, name, vendor, source: 'sysfs', percent: busy, encoderPercent: null, decoderPercent: null,
      memoryUsedBytes: num(await read(`${dev}/mem_info_vram_used`)), memoryTotalBytes: num(await read(`${dev}/mem_info_vram_total`)), tempC, powerW,
    })
  }
  return out
}

let cache: { at: number; value: Promise<Metrics> } | null = null

export type Metrics = Awaited<ReturnType<typeof collect>>

async function collect() {
  const [cpu, mem, temp, nv, drm] = await Promise.all([cpuPercent(), memory(), cpuTemp(), nvidiaGpus(), sysfsGpus()])
  const cpus = os.cpus()
  return {
    at: new Date().toISOString(),
    cpu: { percent: cpu.total, cores: cpu.cores, count: cpus.length, model: cpus[0]?.model?.trim() ?? 'CPU', loadAvg: os.loadavg().map(round1), tempC: temp },
    memory: mem,
    gpus: [...drm, ...nv],
    streams: streamStatus(),
  }
}

/** Several admin tabs polling at once share one reading per second. */
export function metrics(): Promise<Metrics> {
  if (cache && Date.now() - cache.at < 1000) return cache.value
  const value = collect()
  cache = { at: Date.now(), value }
  value.catch(() => { cache = null })
  return value
}
