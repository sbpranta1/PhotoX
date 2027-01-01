import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Download, ExternalLink, Fingerprint, Map as MapIcon, MapPin, RefreshCw, Sparkles, Trash2, TriangleAlert, Users, Wand2 } from 'lucide-react'
import { api, ok, type Settings } from '../../api/client'
import { errMsg, useToast } from '../../lib/toast'
import { Badge, Button, confirm, cx, Field, Input, PageSpinner, Progress, Section, Spinner, Switch } from '../../components/ui'
import { googleKeyHelp, isDark, KeyChangedError, loadGoogleMaps, onGoogleAuthFailure } from '../../lib/googleMaps'
import { useSettings } from './common'

type M = Pick<Settings, 'map' | 'geocoding' | 'sharing' | 'faces' | 'smart' | 'create'>
const DATASETS: { v: Settings['geocoding']['dataset']; label: string }[] = [
  { v: 'cities500', label: 'Towns over 500 people (most detail, ~12 MB download)' },
  { v: 'cities1000', label: 'Towns over 1,000 people (recommended, ~10 MB)' },
  { v: 'cities5000', label: 'Towns over 5,000 people (~5 MB)' },
  { v: 'cities15000', label: 'Cities over 15,000 people (smallest, ~3 MB)' },
]
const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
type MapSettings = Settings['map']
type GoogleMapType = MapSettings['google']['mapType']
const PROVIDERS: { v: MapSettings['provider']; label: string; desc: string }[] = [
  { v: 'osm', label: 'OpenStreetMap', desc: 'Free, no account or key. Works with any compatible tile server.' },
  { v: 'google', label: 'Google Maps', desc: 'Familiar Google look with satellite view. Needs a Google Cloud API key; 10,000 map loads a month are free.' },
]
const MAP_TYPES: { v: GoogleMapType; label: string }[] = [
  { v: 'roadmap', label: 'Map' },
  { v: 'satellite', label: 'Satellite' },
  { v: 'hybrid', label: 'Satellite with labels' },
  { v: 'terrain', label: 'Terrain' },
]
const ID_RE = /^[A-Za-z0-9_-]*$/

export function AdminPlaces() {
  const { settings, save } = useSettings()
  const toast = useToast()
  const qc = useQueryClient()
  const [m, setM] = useState<M>()
  const [busy, setBusy] = useState<string | null>(null)
  const [pollUntil, setPollUntil] = useState(0)
  const [test, setTest] = useState<(MapSettings['google'] & { n: number }) | null>(null)
  const geo = useQuery({
    queryKey: ['admin', 'geocoding'], queryFn: () => ok(api.GET('/api/admin/geocoding')),
    refetchInterval: (q) => (q.state.data?.downloading || pollUntil > Date.now() ? 2000 : false),
  })

  const reset = () => { if (settings) setM({ map: { ...settings.map }, geocoding: { ...settings.geocoding }, sharing: { ...settings.sharing }, faces: { ...settings.faces }, smart: { ...settings.smart }, create: { ...settings.create } }) }
  useEffect(reset, [settings])
  if (!settings || !m) return <PageSpinner />

  const dirty = JSON.stringify(m) !== JSON.stringify({ map: settings.map, geocoding: settings.geocoding, sharing: settings.sharing, faces: settings.faces, smart: settings.smart, create: settings.create })
  const setMap = (v: Partial<MapSettings>) => setM({ ...m, map: { ...m.map, ...v } })
  const setGoogle = (v: Partial<MapSettings['google']>) => setM({ ...m, map: { ...m.map, google: { ...m.map.google, ...v } } })
  const osm = m.map.provider === 'osm'
  const tileErr = osm && !/^https?:\/\/.+\{z\}.*\{x\}.*\{y\}/.test(m.map.tileUrl) ? 'Must be an http(s) URL containing {z}, {x} and {y}' : null
  // A turned-off map is not checked, so the rest of the page can still be saved.
  const keyErr = osm || !m.map.enabled ? null : !m.map.google.apiKey ? 'Required for Google Maps' : !ID_RE.test(m.map.google.apiKey) ? 'An API key has only letters, digits, - and _' : null
  const idErr = osm || !m.map.enabled || ID_RE.test(m.map.google.mapId) ? null : 'A Map ID has only letters, digits, - and _'
  const doSave = async () => { setBusy('save'); await save(m); setBusy(null); qc.invalidateQueries({ queryKey: ['admin', 'geocoding'] }) }
  const act = async (key: string, fn: () => Promise<unknown>, msg: (r: any) => string) => {
    setBusy(key)
    try { toast(msg(await fn())); qc.invalidateQueries({ queryKey: ['admin'] }) } catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const n = (x: number) => `${x.toLocaleString()} item${x === 1 ? '' : 's'} queued`
  const g = geo.data

  return (
    <>
      <Section title="Map" description="The Map page shows photos that have GPS coordinates. Map images come from the provider you pick; your photos never leave your server.">
        <div className="space-y-5">
          <Switch checked={m.map.enabled} onChange={(v) => setMap({ enabled: v })} label="Show the Map page" />
          <div className="grid gap-3 md:grid-cols-2" role="radiogroup" aria-label="Map provider">
            {PROVIDERS.map((p) => (
              <button key={p.v} type="button" role="radio" aria-checked={m.map.provider === p.v} disabled={!m.map.enabled} onClick={() => setMap({ provider: p.v })}
                className={cx('rounded-xl border p-4 text-left transition disabled:opacity-50', m.map.provider === p.v
                  ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500 dark:bg-brand-950/40'
                  : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700')}>
                <span className="block font-medium">{p.label}</span>
                <span className="mt-1 block text-xs text-zinc-500">{p.desc}</span>
              </button>
            ))}
          </div>

          {m.map.provider === 'osm' ? (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Tile server URL" hint={tileErr ?? 'Default is OpenStreetMap. For heavy use, a provider like MapTiler or Stadia (free key) is kinder to OSM.'}>
                  <Input value={m.map.tileUrl} disabled={!m.map.enabled} onChange={(e) => setMap({ tileUrl: e.target.value.trim() })} spellCheck={false} className="font-mono text-xs" aria-invalid={!!tileErr} />
                </Field>
                <Field label="Attribution" hint="Credit shown in the corner of the map. Most tile providers require it. HTML links are allowed.">
                  <Input value={m.map.attribution} disabled={!m.map.enabled} onChange={(e) => setMap({ attribution: e.target.value })} spellCheck={false} className="text-xs" />
                </Field>
              </div>
              {m.map.tileUrl !== OSM && <Button size="sm" variant="ghost" onClick={() => setMap({ tileUrl: OSM, attribution: OSM_ATTR })}>Reset to OpenStreetMap</Button>}
            </>
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-3">
                <Field label="API key" hint={keyErr ?? 'A browser key for the Maps JavaScript API. Starts with AIza.'}>
                  <Input value={m.map.google.apiKey} disabled={!m.map.enabled} onChange={(e) => setGoogle({ apiKey: e.target.value.trim() })} spellCheck={false} autoComplete="off" placeholder="AIza..." className="font-mono text-xs" aria-invalid={!!keyErr} />
                </Field>
                <Field label="Map ID (optional)" hint={idErr ?? 'Only for a custom style made in Google Cloud. Leave empty for the standard map.'}>
                  <Input value={m.map.google.mapId} disabled={!m.map.enabled} onChange={(e) => setGoogle({ mapId: e.target.value.trim() })} spellCheck={false} autoComplete="off" className="font-mono text-xs" aria-invalid={!!idErr} />
                </Field>
                <Field label="Default map type" hint="People can still switch type on the map.">
                  <select className="input" value={m.map.google.mapType} disabled={!m.map.enabled} onChange={(e) => setGoogle({ mapType: e.target.value as GoogleMapType })}>
                    {MAP_TYPES.map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}
                  </select>
                </Field>
              </div>
              <GoogleKeyHelp />
              <div className="space-y-3">
                <Button size="sm" onClick={() => setTest({ ...m.map.google, n: (test?.n ?? 0) + 1 })} disabled={!m.map.enabled || !!keyErr || !!idErr}><MapIcon className="size-4" />Test this key</Button>
                {test && <GooglePreview key={test.n} apiKey={test.apiKey} mapId={test.mapId} mapType={test.mapType} />}
              </div>
            </>
          )}
        </div>
      </Section>

      <Section title="Place names" description="Turns GPS coordinates into town and country names for search and the info panel. Uses the free GeoNames list, downloaded once and looked up offline."
        actions={g && <Badge tone={g.downloaded ? 'green' : g.downloading ? 'blue' : g.error ? 'red' : 'amber'}>{g.downloaded ? `${g.places.toLocaleString()} places loaded` : g.downloading ? 'Downloading...' : g.error ? 'Download failed' : 'Not downloaded'}</Badge>}>
        <div className="space-y-4">
          <Switch checked={m.geocoding.enabled} onChange={(v) => setM({ ...m, geocoding: { ...m.geocoding, enabled: v } })} label="Look up place names" description="Needs internet once to fetch the list, then works offline." />
          <Field label="Detail level" hint="Changing it downloads the new list the next time a photo needs a place name, or when you press Download now.">
            <select className="input md:max-w-md" value={m.geocoding.dataset} disabled={!m.geocoding.enabled} onChange={(e) => setM({ ...m, geocoding: { ...m.geocoding, dataset: e.target.value as M['geocoding']['dataset'] } })}>
              {DATASETS.map((d) => <option key={d.v} value={d.v}>{d.label}</option>)}
            </select>
          </Field>
          {g?.error && <p className="text-sm text-red-600">{g.error}</p>}
          {g?.lastDownloadAt && <p className="text-xs text-zinc-500">Last downloaded {new Date(g.lastDownloadAt).toLocaleString()} ({g.dataset}). Data &copy; GeoNames, CC BY 4.0.</p>}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => act('dl', () => ok(api.POST('/api/admin/geocoding/download')).then(() => setPollUntil(Date.now() + 15_000)), () => 'Download started')} loading={busy === 'dl' || g?.downloading} disabled={dirty || !settings.geocoding.enabled}><Download className="size-4" />Download now</Button>
            <Button variant="ghost" onClick={() => act('places', () => ok(api.POST('/api/admin/jobs/reprocess', { body: { scope: 'places' } })).then((r) => r.affected), n)} loading={busy === 'places'} disabled={dirty || !settings.geocoding.enabled}><MapPin className="size-4" />Re-run place lookup for all photos</Button>
          </div>
        </div>
      </Section>

      <Section title="Sharing" description="Family members can always share albums with each other. Public links let anyone with the link view photos without an account. Duo pairs two libraries.">
        <div className="space-y-4">
          <Switch checked={m.sharing.publicLinksEnabled} onChange={(v) => setM({ ...m, sharing: { ...m.sharing, publicLinksEnabled: v } })} label="Allow public links" description="Turning this off stops every existing link from working until you turn it back on." />
          <Field label="Maximum link lifetime (days)" hint="Leave empty to allow links that never expire. Longer requests are shortened to this.">
            <Input type="number" min={1} max={3650} className="md:max-w-48" disabled={!m.sharing.publicLinksEnabled} value={m.sharing.maxLinkDays ?? ''} placeholder="No limit"
              onChange={(e) => setM({ ...m, sharing: { ...m.sharing, maxLinkDays: e.target.value ? Math.min(3650, Math.max(1, Math.round(Number(e.target.value)) || 1)) : null } })} />
          </Field>
          <Switch checked={m.sharing.duoEnabled} onChange={(v) => setM({ ...m, sharing: { ...m.sharing, duoEnabled: v } })} label="Allow Duo (partner sharing)"
            description="Two people pair their libraries: each sees the other's photos, and files they both have are stored once. Turning this off hides partner photos; nothing is deleted." />
        </div>
      </Section>

      <FaceGrouping enabled={m.faces.enabled} onChange={(v) => setM({ ...m, faces: { enabled: v } })} dirty={dirty} saved={settings.faces.enabled} />

      <SmartSearch value={m.smart} onChange={(v) => setM({ ...m, smart: { ...m.smart, ...v } })} dirty={dirty} saved={settings.smart.enabled} />

      <Creations value={m.create} onChange={(v) => setM({ ...m, create: { ...m.create, ...v } })} />

      <Section title="Duplicate detection" description="Each photo gets a visual fingerprint so the Duplicates page can find near-identical shots, resized copies and re-saved JPEGs. With Smart search on, edited copies, crops and burst shots are found as well.">
        <Button variant="ghost" onClick={() => act('hashes', () => ok(api.POST('/api/admin/jobs/reprocess', { body: { scope: 'hashes' } })).then((r) => r.affected), n)} loading={busy === 'hashes'}><Fingerprint className="size-4" />Fingerprint photos that are missing one</Button>
      </Section>

      <div className="flex justify-end gap-2">
        {dirty && <Button variant="ghost" onClick={reset}>Discard</Button>}
        <Button variant="primary" onClick={doSave} loading={busy === 'save'} disabled={!dirty || !!tileErr || !!keyErr || !!idErr}>Save changes</Button>
      </div>
    </>
  )
}

function GoogleKeyHelp() {
  const origin = location.origin
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-brand-600 hover:underline dark:text-brand-400">{text}<ExternalLink className="size-3" /></a>
  return (
    <details className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm dark:border-zinc-800 dark:bg-zinc-900/50">
      <summary className="cursor-pointer font-medium">How to get a Google Maps API key</summary>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-zinc-600 dark:text-zinc-400">
        <li>Open the {link('https://console.cloud.google.com/projectcreate', 'Google Cloud console')} and create a project (for example "PhotoX").</li>
        <li>Turn on billing for the project. Google needs a card on file even for free use; 10,000 map loads a month cost nothing.</li>
        <li>Enable the {link('https://console.cloud.google.com/apis/library/maps-backend.googleapis.com', 'Maps JavaScript API')}.</li>
        <li>Go to {link('https://console.cloud.google.com/google/maps-apis/credentials', 'Keys & Credentials')} and create an API key.</li>
        <li>Edit the key. Under <b>Application restrictions</b> pick <b>Websites</b> and add <code className="rounded bg-zinc-200 px-1 dark:bg-zinc-800">{origin}/*</code> (and every other address you open PhotoX on). Under <b>API restrictions</b> pick <b>Maps JavaScript API</b>.</li>
        <li>Paste the key above, press <b>Test this key</b>, then <b>Save changes</b>.</li>
      </ol>
      <p className="mt-3 text-xs text-zinc-500">The key is sent to the browser of everyone who opens the Map page; that is how Google Maps works. The website restriction is what stops others from using it. To avoid surprise bills, set a quota or budget alert in Google Cloud.</p>
    </details>
  )
}

/** Loads a small Google map with the typed-in key and reports whether Google accepted it. */
function GooglePreview({ apiKey, mapId, mapType }: { apiKey: string; mapId: string; mapType: GoogleMapType }) {
  const el = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ s: 'loading' | 'ok' | 'error'; text?: string; reload?: boolean }>({ s: 'loading' })
  useEffect(() => {
    let done = false, timer = 0
    const node = el.current
    const off = onGoogleAuthFailure(apiKey, () => { done = true; clearTimeout(timer); setState({ s: 'error', text: googleKeyHelp() }) })
    loadGoogleMaps(apiKey).then(({ maps, core }) => {
      if (done || !el.current) return
      const map = new maps.Map(el.current, { center: { lat: 48.8584, lng: 2.2945 }, zoom: 15, mapTypeId: mapType, mapId: mapId || undefined, streetViewControl: false, colorScheme: isDark() ? 'DARK' : 'LIGHT' })
      // Google reports a bad key a moment after the tiles start, so wait briefly before calling it good.
      core.event.addListenerOnce(map, 'tilesloaded', () => { timer = window.setTimeout(() => { if (!done) setState({ s: 'ok' }) }, 2500) })
    }).catch((e: Error) => {
      if (done) return
      // Google allows one key per page load, so testing a second key needs a reload. Unsaved edits are lost then.
      setState(e instanceof KeyChangedError
        ? { s: 'error', reload: true, text: 'A different key was already tested on this page. Save or note the new key, then reload the page to test it.' }
        : { s: 'error', text: e.message })
    })
    return () => { done = true; clearTimeout(timer); off(); node?.replaceChildren() }
  }, [apiKey, mapId, mapType])
  return (
    <div className="space-y-2">
      <div ref={el} className="h-56 w-full overflow-hidden rounded-lg bg-zinc-200 dark:bg-zinc-800" />
      <p className={cx('flex items-start gap-2 text-sm', state.s === 'ok' ? 'text-green-700 dark:text-green-400' : state.s === 'error' ? 'text-red-600' : 'text-zinc-500')}>
        {state.s === 'loading' ? <Spinner className="size-4" /> : state.s === 'ok' ? <CircleCheck className="size-4 shrink-0" /> : <TriangleAlert className="size-4 shrink-0" />}
        {state.s === 'loading' ? 'Loading Google Maps...' : state.s === 'ok' ? 'Google accepted the key. Save changes to use it on the Map page.' : state.text}
      </p>
      {state.reload && <Button size="sm" onClick={() => location.reload()}><RefreshCw className="size-4" />Reload page</Button>}
    </div>
  )
}

/**
 * Face grouping: off until an admin asks for it, because biometric data about one's own family is
 * nobody's default. The models are fetched on enable and verified against a published checksum.
 */
function FaceGrouping({ enabled, onChange, dirty, saved }: { enabled: boolean; onChange: (v: boolean) => void; dirty: boolean; saved: boolean }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const f = useQuery({
    queryKey: ['admin', 'faces'], queryFn: () => ok(api.GET('/api/admin/faces')),
    refetchInterval: (q) => (q.state.data?.downloading || (q.state.data && q.state.data.scanned < q.state.data.total) ? 3000 : false),
  }).data
  const act = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key)
    try { await fn(); toast(msg); qc.invalidateQueries({ queryKey: ['admin', 'faces'] }); qc.invalidateQueries({ queryKey: ['people'] }) }
    catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const wipe = () => act('wipe', async () => {
    if (!(await confirm({
      title: 'Delete all face data?',
      body: 'Every face, every person and every face thumbnail is deleted for everyone, along with the downloaded models. Photos are untouched. This cannot be undone.',
      confirm: 'Delete everything', danger: true,
    }))) throw new Error('cancelled')
    return ok(api.POST('/api/admin/faces/delete-all', { body: { keepModels: false } }))
  }, 'Face data deleted').catch(() => {})
  const pct = f && f.total ? Math.round((f.scanned / f.total) * 100) : 0
  return (
    <Section title="People (face grouping)"
      description="Finds faces in photos and groups the ones that look like the same person, so everyone can browse their own library by who is in it. It all happens on this server: nothing is sent anywhere, and a face is never given a name by itself."
      actions={f && <Badge tone={f.ready ? 'green' : f.downloading ? 'blue' : f.error ? 'red' : enabled ? 'amber' : 'zinc'}>
        {f.ready ? `${f.people.toLocaleString()} people, ${f.faces.toLocaleString()} faces` : f.downloading ? 'Downloading models...' : f.error ? 'Download failed' : enabled ? 'Waiting for models' : 'Off'}
      </Badge>}>
      <div className="space-y-4">
        <Switch checked={enabled} onChange={onChange} label="Group photos by the people in them"
          description="Off to begin with. Switching it on downloads two small face models (about 38 MB, once) and then looks through the library in the background on a single low-priority worker. Anything in a Locked folder is never looked at." />
        {f && enabled && f.total > 0 && (
          <div className="space-y-1">
            <Progress value={pct} />
            <p className="text-xs text-zinc-500">{f.scanned.toLocaleString()} of {f.total.toLocaleString()} photos looked through{f.unassigned > 0 && ` · ${f.unassigned.toLocaleString()} faces not matched to anyone yet`}</p>
          </div>
        )}
        {f?.error && <p className="text-sm text-red-600">{f.error}</p>}
        {f && (
          <ul className="space-y-1 text-xs text-zinc-500">
            {f.models.map((m) => (
              <li key={m.key} className="flex flex-wrap items-center gap-2">
                {m.present ? <CircleCheck className="size-3.5 text-green-600" /> : <TriangleAlert className="size-3.5 text-amber-500" />}
                <code className="font-mono">{m.file}</code>
                <span>{(m.bytes / 1e6).toFixed(1)} MB · {m.licence}</span>
                <a href={m.source} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-brand-600 hover:underline dark:text-brand-400">source<ExternalLink className="size-3" /></a>
              </li>
            ))}
            <li>Offline server? Put those files in <code className="font-mono">{f.modelDir}</code> by hand; the checksum is checked either way.</li>
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => act('rescan', () => ok(api.POST('/api/admin/faces/rescan')), 'Looking through the library again')} loading={busy === 'rescan'} disabled={dirty || !saved}>
            <Users className="size-4" />Look for faces again
          </Button>
          <Button variant="ghost" onClick={wipe} loading={busy === 'wipe'}><Trash2 className="size-4" />Delete all face data</Button>
        </div>
      </div>
    </Section>
  )
}

/**
 * Smart search: off until an admin asks for it, because it means a 420 MB model download and an hour or
 * two of background work on a big library. Same rules as People: checksum-verified model, nothing leaves
 * the server, the Locked folder is never looked at.
 */
function SmartSearch({ value, onChange, dirty, saved }: { value: Settings['smart']; onChange: (v: Partial<Settings['smart']>) => void; dirty: boolean; saved: boolean }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const f = useQuery({
    queryKey: ['admin', 'smart'], queryFn: () => ok(api.GET('/api/admin/smart')),
    refetchInterval: (q) => (q.state.data?.downloading || q.state.data?.indexing || (q.state.data?.enabled && q.state.data.indexed < q.state.data.total) ? 3000 : false),
  }).data
  const act = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key)
    try { await fn(); toast(msg); qc.invalidateQueries({ queryKey: ['admin', 'smart'] }) }
    catch (e) { toast(errMsg(e), 'error') }
    setBusy(null)
  }
  const wipe = () => act('wipe', async () => {
    if (!(await confirm({
      title: 'Delete all Smart search data?',
      body: 'The index of what is in every photo is deleted for everyone, along with the downloaded model. Photos are untouched. Searching by content stops working until the library is indexed again.',
      confirm: 'Delete everything', danger: true,
    }))) throw new Error('cancelled')
    return ok(api.POST('/api/admin/smart/delete-all', { body: { keepModels: false } }))
  }, 'Smart search data deleted').catch(() => {})
  const pct = f && f.total ? Math.round((f.indexed / f.total) * 100) : 0
  const mb = f ? Math.round(f.models.reduce((n, m) => n + m.bytes, 0) / 1e6) : 420
  const where = f?.provider === 'cuda' ? 'NVIDIA GPU' : f?.provider === 'cpu' ? 'CPU' : f?.provider === 'test' ? 'test engine' : null
  return (
    <Section title="Smart search"
      description="Find photos by what is in them: search for beach, food, dog, snow, screenshots or birthday cake without anyone having tagged anything. It also helps the Duplicates page spot edited copies and burst shots. Everything runs on this server; no photo is sent anywhere."
      actions={f && <Badge tone={f.ready && f.indexed >= f.total ? 'green' : f.downloading || f.indexing ? 'blue' : f.error ? 'red' : value.enabled ? 'amber' : 'zinc'}>
        {f.downloading ? 'Downloading model...' : f.error ? 'Download failed' : f.ready ? (f.indexed >= f.total ? `${f.indexed.toLocaleString()} photos indexed` : `Indexing ${pct}%`) : value.enabled ? 'Waiting for model' : 'Off'}
      </Badge>}>
      <div className="space-y-4">
        <Switch checked={value.enabled} onChange={(v) => onChange({ enabled: v })} label="Search photos by what is in them"
          description={`Off to begin with. Switching it on downloads the CLIP model (about ${mb} MB, once) and then indexes the library in the background on one low-priority worker. On a Ryzen 5 that is roughly 10 photos a second, so 20,000 photos take about half an hour. Anything in a Locked folder is never looked at.`} />
        <Switch checked={value.gpu} onChange={(v) => onChange({ gpu: v })} disabled={!value.enabled} label="Use the NVIDIA GPU"
          description="Faster indexing when the server image was built with CUDA (see the README). Without it this quietly falls back to the CPU, which is fine for a family library." />
        {f && f.enabled && where && (
          <p className="text-xs text-zinc-500">Running on the {where}.{f.gpu && f.provider === 'cpu' && f.gpuError && <span className="text-amber-600"> The GPU could not be used: {f.gpuError}</span>}</p>
        )}
        {f && value.enabled && f.total > 0 && (
          <div className="space-y-1">
            <Progress value={pct} />
            <p className="text-xs text-zinc-500">{f.indexed.toLocaleString()} of {f.total.toLocaleString()} photos and videos indexed</p>
          </div>
        )}
        {f?.error && <p className="text-sm text-red-600">{f.error}</p>}
        {f && (
          <ul className="space-y-1 text-xs text-zinc-500">
            {f.models.map((m) => (
              <li key={m.key} className="flex flex-wrap items-center gap-2">
                {m.present ? <CircleCheck className="size-3.5 text-green-600" /> : <TriangleAlert className="size-3.5 text-amber-500" />}
                <code className="font-mono">{m.file}</code>
                <span>{(m.bytes / 1e6).toFixed(1)} MB · {m.licence}</span>
                <a href={m.source} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-brand-600 hover:underline dark:text-brand-400">source<ExternalLink className="size-3" /></a>
              </li>
            ))}
            <li>Offline server? Put those files in <code className="font-mono">{f.modelDir}</code> by hand; the checksum is checked either way.</li>
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => act('rescan', () => ok(api.POST('/api/admin/smart/rescan')), 'Indexing whatever is missing')} loading={busy === 'rescan'} disabled={dirty || !saved}>
            <Sparkles className="size-4" />Index missing photos
          </Button>
          <Button variant="ghost" onClick={wipe} loading={busy === 'wipe'}><Trash2 className="size-4" />Delete all Smart search data</Button>
        </div>
      </div>
    </Section>
  )
}

function Creations({ value, onChange }: { value: Settings['create']; onChange: (v: Partial<Settings['create']>) => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const f = useQuery({
    queryKey: ['admin', 'create'], queryFn: () => ok(api.GET('/api/admin/create')),
    refetchInterval: (q) => (q.state.data?.downloading || (q.state.data?.queued ?? 0) > 0 ? 3000 : false),
  }).data
  const retry = async () => {
    setBusy(true)
    try { await ok(api.POST('/api/admin/create/download')); toast('Downloading the AI models'); qc.invalidateQueries({ queryKey: ['admin', 'create'] }) }
    catch (e) { toast(errMsg(e), 'error') }
    setBusy(false)
  }
  const mb = f ? Math.round(f.models.reduce((n, m) => n + m.bytes, 0) / 1e6) : 49
  return (
    <Section title="Creations"
      description="The Create tab in the app: collages, highlight videos with music, animations from bursts, and photo remixes (pencil, watercolor). Everything is made on this server and saved as a new item in the person's library; no photo is sent anywhere."
      actions={f && <Badge tone={!f.enabled ? 'zinc' : f.downloading ? 'blue' : f.error ? 'red' : f.ai && !f.ready ? 'amber' : 'green'}>
        {!f.enabled ? 'Off' : f.downloading ? 'Downloading models...' : f.error ? 'Download failed' : f.ai && !f.ready ? 'Waiting for models' : f.queued ? `${f.queued} being made` : 'Ready'}
      </Badge>}>
      <div className="space-y-4">
        <Switch checked={value.enabled} onChange={(v) => onChange({ enabled: v })} label="Let people make creations"
          description="On by default. Off hides collages, movies, animations, cinematic photos and remixes in the app; creations already made stay in people's libraries." />
        <Switch checked={value.ai} onChange={(v) => onChange({ ai: v })} disabled={!value.enabled} label="AI creations"
          description={`Adds cinematic photos (a 3D zoom from a depth model) and the Ink, Anime and Dreamy remix styles. Switching it on downloads four small models (about ${mb} MB, once, all Apache-2.0). They run on the CPU in a few seconds per photo.`} />
        {f?.error && <p className="text-sm text-red-600">{f.error}</p>}
        {f && value.ai && (
          <ul className="space-y-1 text-xs text-zinc-500">
            {f.models.map((m) => (
              <li key={m.key} className="flex flex-wrap items-center gap-2">
                {m.present ? <CircleCheck className="size-3.5 text-green-600" /> : <TriangleAlert className="size-3.5 text-amber-500" />}
                <code className="font-mono">{m.file}</code>
                <span>{(m.bytes / 1e6).toFixed(1)} MB · {m.licence}</span>
                <a href={m.source} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-brand-600 hover:underline dark:text-brand-400">source<ExternalLink className="size-3" /></a>
              </li>
            ))}
            <li>Offline server? Put those files in <code className="font-mono">{f.modelDir}</code> by hand; the checksum is checked either way.</li>
          </ul>
        )}
        {f && f.ai && !f.ready && !f.downloading && (
          <Button onClick={retry} loading={busy}><Wand2 className="size-4" />Download the AI models again</Button>
        )}
      </div>
    </Section>
  )
}
