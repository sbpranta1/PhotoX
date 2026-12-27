import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Cpu, FlaskConical, Info, MonitorPlay, RefreshCw, RotateCcw } from 'lucide-react'
import { api, ok, type Settings, type TranscodeHardware } from '../../api/client'
import { errMsg, useToast } from '../../lib/toast'
import { Badge, Button, Field, Input, PageSpinner, Section, Spinner, Switch, confirm, cx } from '../../components/ui'
import { useSettings } from './common'

type T = Settings['transcode']
type TestResult = { ok: boolean; ms: number; method: string; command: string; log: string }

const ACCEL: { v: T['accel']; label: string; hint: string }[] = [
  { v: 'none', label: 'None (CPU only)', hint: 'Encode on the processor. Works everywhere, but slow and power hungry for long videos.' },
  { v: 'vaapi', label: 'VAAPI (AMD Radeon / Intel on Linux)', hint: 'The standard Linux GPU video API. Use this for AMD Ryzen APUs like the 3400G and for most Intel iGPUs.' },
  { v: 'qsv', label: 'Intel Quick Sync (QSV)', hint: 'Intel GPUs with the oneVPL / Media SDK runtime. VAAPI also works on Intel and is simpler to set up.' },
  { v: 'nvenc', label: 'NVIDIA NVENC', hint: 'NVIDIA GeForce / Quadro cards. Needs the NVIDIA driver and the NVIDIA Container Toolkit in Docker.' },
  { v: 'amf', label: 'AMD AMF (Windows only)', hint: 'AMD\'s Windows encoder. On Linux pick VAAPI instead.' },
  { v: 'v4l2m2m', label: 'V4L2 (Raspberry Pi / ARM boards)', hint: 'Hardware encoder on Raspberry Pi and similar boards. H.264 only.' },
]
const needsDevice = (a: T['accel']) => a === 'vaapi' || a === 'qsv' || a === 'v4l2m2m'

const POLICY: { v: T['policy']; label: string; hint: string }[] = [
  { v: 'optimal', label: 'When needed or too large (recommended)', hint: 'Makes a copy when the browser can\'t play the original, or when it is bigger than the target resolution or bitrate. Originals are never changed.' },
  { v: 'required', label: 'Only when the browser can\'t play it', hint: 'For example HEVC from iPhones, 10-bit video, MKV/AVI files. Large but playable files are streamed as they are.' },
  { v: 'all', label: 'Every video', hint: 'Always make a streaming copy. Uses the most disk space and GPU time.' },
  { v: 'disabled', label: 'Never', hint: 'Always stream originals. Some videos won\'t play in some browsers.' },
]

export function AdminTranscode() {
  const { settings, save } = useSettings()
  const toast = useToast()
  const qc = useQueryClient()
  const [t, setT] = useState<T>()
  const [busy, setBusy] = useState<string | null>(null)
  const [test, setTest] = useState<TestResult | null>(null)
  const hw = useQuery({ queryKey: ['admin', 'transcode-hw'], queryFn: () => ok(api.GET('/api/admin/transcode/hardware')), staleTime: 60_000 })

  const reset = () => { if (settings) setT({ ...settings.transcode }) }
  useEffect(reset, [settings])
  if (!settings || !t) return <PageSpinner />

  const set = <K extends keyof T>(k: K, v: T[K]) => { setT({ ...t, [k]: v }); setTest(null) }
  const dirty = JSON.stringify(t) !== JSON.stringify(settings.transcode)
  const bitrateErr = t.maxBitrate && !/^\d+(\.\d+)?[kKmM]?$/.test(t.maxBitrate) ? 'Use a number like 8M or 4000k' : null
  const audioErr = !/^\d+[kK]$/.test(t.audioBitrate) ? 'Use a value like 128k' : null
  const accel = ACCEL.find((a) => a.v === t.accel) ?? ACCEL[0]
  const policy = POLICY.find((p) => p.v === t.policy) ?? POLICY[0]
  const hevc10 = t.accel === 'vaapi' && t.videoCodec === 'hevc'

  const doSave = async () => { setBusy('save'); await save({ transcode: t }); setBusy(null) }
  const runTest = async () => {
    setBusy('test'); setTest(null)
    try { setTest(await ok(api.POST('/api/admin/transcode/test', { body: t }))) } catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const reencode = async () => {
    if (!(await confirm({ title: 'Re-encode all videos?', body: 'Every video gets a new streaming copy with the saved settings. Originals are not touched. On a big library this keeps the GPU busy for a while.', confirm: 'Re-encode' }))) return
    setBusy('re')
    try { const r = await ok(api.POST('/api/admin/jobs/reprocess', { body: { scope: 'transcode' } })); toast(`${r.affected} video${r.affected === 1 ? '' : 's'} queued`); qc.invalidateQueries({ queryKey: ['admin', 'jobs'] }) } catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const useRyzen = () => { setT({ ...t, accel: 'vaapi', device: '/dev/dri/renderD128', videoCodec: 'h264', hwDecode: true, fallbackToSoftware: true }); setTest(null) }

  return (
    <>
      <Section title="Hardware acceleration" description="Use the graphics chip to convert videos. It is many times faster than the CPU and keeps the server quiet."
        actions={<Button size="sm" variant="ghost" onClick={() => hw.refetch()} loading={hw.isFetching}><RefreshCw className="size-4" />Detect again</Button>}>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Acceleration API" hint={accel.hint}>
            <select className="input" value={t.accel} onChange={(e) => set('accel', e.target.value as T['accel'])}>
              {ACCEL.map((a) => <option key={a.v} value={a.v}>{a.label}</option>)}
            </select>
          </Field>
          <Field label="Graphics device" hint={needsDevice(t.accel)
            ? 'The GPU render node. On a single-GPU Linux machine this is almost always /dev/dri/renderD128.'
            : t.accel === 'nvenc' ? 'NVENC picks the NVIDIA card itself; no device path needed.' : 'Not used with this option.'}>
            <DevicePicker value={t.device} onChange={(v) => set('device', v)} hw={hw.data} disabled={!needsDevice(t.accel)} />
          </Field>
        </div>

        {t.accel !== 'none' && (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <Switch checked={t.hwDecode} onChange={(v) => set('hwDecode', v)} label="Hardware decoding" description="Also read the source video on the GPU. Turn off if some videos come out green or garbled." />
            <Switch checked={t.fallbackToSoftware} onChange={(v) => set('fallbackToSoftware', v)} label="Fall back to CPU if the GPU fails" description="Recommended. Formats the GPU can't handle are converted on the CPU instead of failing." />
          </div>
        )}

        <div className="mt-4 rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm dark:border-brand-900 dark:bg-brand-950/40">
          <div className="flex gap-3">
            <Info className="mt-0.5 size-4 shrink-0 text-brand-600" />
            <div className="space-y-1.5">
              <p className="font-medium text-zinc-900 dark:text-zinc-100">AMD Ryzen with Radeon graphics (e.g. Ryzen 5 3400G, Vega 11)</p>
              <p className="text-zinc-600 dark:text-zinc-400">Choose <b>VAAPI</b>, device <code>/dev/dri/renderD128</code>, codec <b>H.264</b>. HEVC 8-bit also works. The Vega iGPU can't <i>encode</i> AV1 or 10-bit HEVC, but it decodes 10-bit HEVC from phones fine. The Debian host needs <code>firmware-amd-graphics</code> so <code>/dev/dri/renderD128</code> exists, and docker-compose must pass <code>/dev/dri</code> into the container (see the README). The VAAPI driver itself is already in the PhotoX image.</p>
              {(t.accel !== 'vaapi' || t.device !== '/dev/dri/renderD128' || t.videoCodec !== 'h264') && <Button size="sm" className="mt-1" onClick={useRyzen}><Cpu className="size-4" />Use these settings</Button>}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button onClick={runTest} loading={busy === 'test'}><FlaskConical className="size-4" />Test {dirty ? 'these (unsaved) settings' : 'settings'}</Button>
          <span className="text-xs text-zinc-500">Encodes a 3-second 1080p test clip and reports which method worked.</span>
        </div>
        {test && <TestOutput r={test} accel={t.accel} />}
      </Section>

      <DetectedHardware hw={hw.data} loading={hw.isPending} error={hw.error} />

      <Section title="When to convert" description="PhotoX always keeps your original file. A converted copy is only used for smooth playback in the browser and apps.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Convert videos" hint={policy.hint}>
            <select className="input" value={t.policy} onChange={(e) => set('policy', e.target.value as T['policy'])}>{POLICY.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</select>
          </Field>
          <Field label="Parallel conversions" hint="How many videos convert at once. 1 is right for an iGPU; 2 can help on a dedicated GPU.">
            <select className="input" value={t.concurrency} onChange={(e) => set('concurrency', Number(e.target.value))}>{[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</select>
          </Field>
        </div>
      </Section>

      <Section title="Output quality">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Video codec" hint={hevc10 ? 'HEVC is smaller but not every browser plays it (Firefox on Linux does not). H.264 is the safe choice.' : 'H.264 plays everywhere. HEVC is about 30% smaller but has weaker browser support.'}>
            <select className="input" value={t.videoCodec} onChange={(e) => set('videoCodec', e.target.value as T['videoCodec'])}>
              <option value="h264">H.264 (best compatibility)</option><option value="hevc">HEVC / H.265 (smaller)</option>
            </select>
          </Field>
          <Field label="Target resolution" hint="Videos bigger than this are scaled down. Smaller ones are never scaled up.">
            <select className="input" value={t.resolution} onChange={(e) => set('resolution', e.target.value as T['resolution'])}>
              {(['480', '720', '1080', '1440', '2160'] as const).map((r) => <option key={r} value={r}>{r === '2160' ? '4K (2160p)' : `${r}p`}</option>)}
              <option value="original">Keep original size</option>
            </select>
          </Field>
          <Field label={`Quality (CRF / QP): ${t.quality}`} hint="Lower is better quality and bigger files. 23 is a good default; 18 is near-lossless.">
            <input type="range" min={15} max={35} value={t.quality} onChange={(e) => set('quality', Number(e.target.value))} className="mt-2.5 w-full accent-brand-500" />
          </Field>
          <Field label="Maximum bitrate" hint={bitrateErr ?? 'Optional cap, e.g. 8M. Empty means no cap. With "When needed or too large", videos far above it are converted.'}>
            <Input value={t.maxBitrate} placeholder="No cap" onChange={(e) => set('maxBitrate', e.target.value.trim())} aria-invalid={!!bitrateErr} />
          </Field>
          <Field label="Audio bitrate" hint={audioErr ?? 'AAC stereo. 128k is plenty for phone videos.'}>
            <select className="input" value={t.audioBitrate} onChange={(e) => set('audioBitrate', e.target.value)}>
              {['96k', '128k', '160k', '192k', '256k', '320k'].concat(['96k', '128k', '160k', '192k', '256k', '320k'].includes(t.audioBitrate) ? [] : [t.audioBitrate]).map((b) => <option key={b}>{b}</option>)}
            </select>
          </Field>
          <Field label="HDR tone mapping" hint="Converts HDR (e.g. iPhone Dolby Vision / HLG) to normal colours so it doesn't look washed out. Done on the CPU.">
            <select className="input" value={t.tonemap} onChange={(e) => set('tonemap', e.target.value as T['tonemap'])}>
              <option value="hable">Hable (recommended)</option><option value="reinhard">Reinhard</option><option value="mobius">Mobius</option><option value="disabled">Off</option>
            </select>
          </Field>
        </div>
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer select-none font-medium text-zinc-600 dark:text-zinc-400">CPU encoder options</summary>
          <div className="mt-3 grid gap-4 md:grid-cols-3">
            <Field label="Preset" hint="Only used for CPU encoding. Slower presets give smaller files for the same quality.">
              <select className="input" value={t.preset} onChange={(e) => set('preset', e.target.value as T['preset'])}>
                {(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'] as const).map((p) => <option key={p}>{p}</option>)}
              </select>
            </Field>
            <Field label="CPU threads" hint="0 lets ffmpeg decide. Lower it to keep the server responsive while converting.">
              <Input type="number" min={0} max={64} value={t.threads} onChange={(e) => set('threads', Math.min(64, Math.max(0, Math.round(Number(e.target.value) || 0))))} />
            </Field>
          </div>
        </details>
      </Section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" onClick={reencode} loading={busy === 're'} disabled={dirty}><RotateCcw className="size-4" />Re-encode all videos</Button>
        <div className="flex gap-2">
          {dirty && <Button variant="ghost" onClick={() => { reset(); setTest(null) }}>Discard</Button>}
          <Button variant="primary" onClick={doSave} loading={busy === 'save'} disabled={!dirty || !!bitrateErr || !!audioErr}>Save changes</Button>
        </div>
      </div>
      {dirty && <p className="-mt-3 text-right text-xs text-zinc-500">New settings apply to videos uploaded after you save. Use "Re-encode all videos" to redo existing ones.</p>}
    </>
  )
}

function DevicePicker({ value, onChange, hw, disabled }: { value: string; onChange: (v: string) => void; hw?: TranscodeHardware; disabled?: boolean }) {
  const devices = (hw?.devices ?? []).filter((d) => d.kind === 'render')
  const known = devices.some((d) => d.path === value)
  const [custom, setCustom] = useState(false)
  if (!disabled && devices.length && !custom && (known || !value)) {
    return (
      <select className="input" value={value} onChange={(e) => (e.target.value === '__custom' ? setCustom(true) : onChange(e.target.value))}>
        {!value && <option value="">Pick a device</option>}
        {devices.map((d) => <option key={d.path} value={d.path}>{d.path} ({d.name}{d.driver ? `, ${d.driver}` : ''})</option>)}
        <option value="__custom">Other path...</option>
      </select>
    )
  }
  return (
    <div className="flex gap-2">
      <Input value={value} disabled={disabled} onChange={(e) => onChange(e.target.value.trim())} placeholder="/dev/dri/renderD128" spellCheck={false} className="font-mono" list="px-gpu-devices" />
      <datalist id="px-gpu-devices">{['/dev/dri/renderD128', '/dev/dri/renderD129', '/dev/video11'].map((p) => <option key={p} value={p} />)}</datalist>
      {devices.length > 0 && !disabled && <Button variant="ghost" onClick={() => { setCustom(false); onChange(devices[0].path) }}>Detected</Button>}
    </div>
  )
}

function DetectedHardware({ hw, loading, error }: { hw?: TranscodeHardware; loading: boolean; error: unknown }) {
  const want = ['h264_vaapi', 'hevc_vaapi', 'h264_qsv', 'hevc_qsv', 'h264_nvenc', 'hevc_nvenc', 'h264_amf', 'hevc_amf', 'h264_v4l2m2m', 'libx264', 'libx265']
  return (
    <Section title="Detected on this server" description="What PhotoX can see from inside its container.">
      {loading ? <Spinner /> : error ? <p className="text-sm text-red-600">{errMsg(error)}</p> : hw && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2 text-sm">
            <Row k="ffmpeg">{hw.ffmpeg.found ? <span className="font-mono text-xs">{hw.ffmpeg.version}</span> : <Badge tone="red">not found</Badge>}</Row>
            {hw.ffmpeg.found && <Row k="GPU APIs">{hw.ffmpeg.hwaccels.length ? hw.ffmpeg.hwaccels.map((h) => <Badge key={h}>{h}</Badge>) : <span className="text-zinc-500">none</span>}</Row>}
            {hw.ffmpeg.found && <Row k="Encoders">{want.map((e) => <Badge key={e} tone={hw.ffmpeg.encoders.includes(e) ? 'green' : 'zinc'}>{e}</Badge>)}</Row>}
            <Row k="Platform"><span>{hw.platform}</span></Row>
          </div>
          <div className="space-y-3">
            {hw.devices.length === 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                No GPU devices visible. On Linux, check <code>ls -l /dev/dri</code> on the host and that docker-compose passes <code>/dev/dri</code> through with the render group (see the README).
              </div>
            )}
            {hw.devices.map((d) => (
              <div key={d.path} className="rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800">
                <div className="flex flex-wrap items-center gap-2"><MonitorPlay className="size-4 text-zinc-400" /><span className="font-mono text-xs">{d.path}</span><span className="font-medium">{d.name}</span>{d.driver && <Badge tone="blue">{d.driver}</Badge>}</div>
                {d.vaapi && (d.vaapi.available ? (
                  <div className="mt-2 space-y-1 text-xs">
                    {d.vaapi.driver && <p className="text-zinc-500">VA-API driver: {d.vaapi.driver}</p>}
                    <p><span className="text-zinc-500">Can decode:</span> {d.vaapi.decode.join(', ') || 'none'}</p>
                    <p><span className="text-zinc-500">Can encode:</span> {d.vaapi.encode.join(', ') || 'none'}</p>
                  </div>
                ) : <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">VA-API not working: {d.vaapi.error ?? 'unknown error'}</p>)}
              </div>
            ))}
          </div>
        </div>
      )}
    </Section>
  )
}

const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="flex gap-3"><span className="w-20 shrink-0 text-zinc-500">{k}</span><div className="flex min-w-0 flex-wrap gap-1">{children}</div></div>
)

function TestOutput({ r, accel }: { r: TestResult; accel: T['accel'] }) {
  return (
    <div className={cx('mt-4 rounded-xl border p-4 text-sm', r.ok ? 'border-green-300 bg-green-50 dark:border-green-900 dark:bg-green-950/30' : 'border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/30')}>
      <p className="font-medium">
        {r.ok ? (accel === 'none' ? 'Works on the CPU' : `Works on the GPU: ${r.method}`) : `Test failed: ${r.method}`}
        {r.ms > 0 && <span className="ml-2 font-normal text-zinc-500">{(r.ms / 1000).toFixed(1)} s</span>}
      </p>
      {!r.ok && accel !== 'none' && <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">Check the device path, that the container can see /dev/dri, and that the VA-API driver is installed. With "Fall back to CPU" on, videos still convert, just slower.</p>}
      {r.command && <p className="mt-2 break-all font-mono text-xs text-zinc-600 dark:text-zinc-400">{r.command}</p>}
      {r.log && <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-black/5 p-2 font-mono text-[11px] dark:bg-white/5">{r.log}</pre>}
    </div>
  )
}
