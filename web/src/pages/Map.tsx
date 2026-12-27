import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import Supercluster from 'supercluster'
import { Images, MapPinOff, RefreshCw, TriangleAlert } from 'lucide-react'
import { api, ok, type S, type TimelineAsset } from '../api/client'
import { Viewer } from '../components/Viewer'
import { Button, Empty, PageSpinner } from '../components/ui'
import { googleKeyHelp, isDark, KeyChangedError, loadGoogleMaps, onGoogleAuthFailure } from '../lib/googleMaps'
import { buildPins, inBoxes, MAX_CLUSTER_ZOOM, pinHtml, viewBoxes, type PinProps } from '../lib/mapPins'

type Marker = { id: string; lat: number; lon: number; takenAt: string; type: 'image' | 'video' }
type MapConfig = S['MapConfig']
type Index = Supercluster<PinProps>
type ViewProps = { markers: Marker[]; index: Index; onOpen: (items: PinProps[]) => void; onVisible: (list: Marker[]) => void }

/** Minimal timeline item for the viewer; it loads the full details itself. */
const asItem = (m: Pick<Marker, 'id' | 'takenAt' | 'type'>): TimelineAsset => ({
  id: m.id, type: m.type, status: 'ready', width: null, height: null, takenAt: m.takenAt, durationMs: null, isFavorite: false, thumbhash: null, deletedAt: null,
})
const byNewest = (a: { takenAt: string }, b: { takenAt: string }) => b.takenAt.localeCompare(a.takenAt)

export function MapPage() {
  const qc = useQueryClient()
  const cfg = useQuery({ queryKey: ['map', 'config'], queryFn: () => ok(api.GET('/api/map/config')), staleTime: 5 * 60_000 })
  const q = useQuery({ queryKey: ['map', 'markers'], queryFn: () => ok(api.GET('/api/map/markers')), staleTime: 60_000 })
  const [visible, setVisible] = useState<Marker[]>([])
  const [viewer, setViewer] = useState<{ items: TimelineAsset[]; index: number } | null>(null)
  const [forceOsm, setForceOsm] = useState(false)
  const markers = q.data as Marker[] | undefined

  const index = useMemo(() => {
    if (!markers) return null
    const sc = new Supercluster<PinProps>({ radius: 70, maxZoom: MAX_CLUSTER_ZOOM })
    sc.load(markers.map((m) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [m.lon, m.lat] }, properties: { id: m.id, takenAt: m.takenAt, type: m.type } })))
    return sc
  }, [markers])

  if (q.isPending || cfg.isPending) return <PageSpinner />
  if (q.isError || cfg.isError) return <p className="p-6 text-sm text-red-600">{(q.error ?? cfg.error)?.message}</p>
  const c = cfg.data as MapConfig
  if (!c.enabled) return <Empty icon={<MapPinOff className="size-10" />} title="The map is turned off">An admin has turned off the Map page in Admin &gt; Maps &amp; sharing.</Empty>
  if (!markers?.length || !index) return <Empty icon={<MapPinOff className="size-10" />} title="No photos with a location yet">Photos from phones usually include GPS. They appear here once uploaded and processed.</Empty>

  const open = (items: PinProps[]) => setViewer({ items: [...items].sort(byNewest).map(asItem), index: 0 })
  const view: ViewProps = { markers, index, onOpen: open, onVisible: setVisible }

  return (
    <div className="relative h-full min-h-96">
      {c.google && !forceOsm
        ? <GoogleView {...view} apiKey={c.google.apiKey} mapId={c.google.mapId} mapType={c.google.mapType} onUseOsm={() => setForceOsm(true)} />
        : <LeafletView {...view} tileUrl={c.tileUrl} attribution={c.attribution} />}
      <div className="pointer-events-none absolute inset-x-0 bottom-6 z-[500] flex justify-center px-4">
        <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-white/95 py-1.5 pl-4 pr-1.5 text-sm shadow-lg dark:bg-zinc-900/95">
          <span>{visible.length.toLocaleString()} item{visible.length === 1 ? '' : 's'} in view</span>
          <Button size="sm" variant="primary" disabled={!visible.length} onClick={() => open(visible)}><Images className="size-4" />View</Button>
        </div>
      </div>
      {viewer && <Viewer view="timeline" items={viewer.items} index={viewer.index} onIndex={(i) => setViewer({ ...viewer, index: i })} onClose={() => setViewer(null)}
        onChanged={() => { qc.invalidateQueries({ queryKey: ['map'] }); qc.invalidateQueries({ queryKey: ['timeline'] }) }} />}
    </div>
  )
}

// ---------- OpenStreetMap / any XYZ tiles (Leaflet) ----------

function LeafletView({ markers, index, onOpen, onVisible, tileUrl, attribution }: ViewProps & { tileUrl: string; attribution: string }) {
  const el = useRef<HTMLDivElement>(null)
  const [lmap, setLmap] = useState<{ map: L.Map; layer: L.LayerGroup } | null>(null)
  const latestMarkers = useRef(markers)
  latestMarkers.current = markers

  // Built once per tile setting; a markers refetch only redraws pins and keeps the user's view.
  useEffect(() => {
    if (!el.current) return
    const m = L.map(el.current, { worldCopyJump: true, zoomControl: true, minZoom: 2 })
    L.tileLayer(tileUrl, { attribution, maxZoom: 19 }).addTo(m)
    m.fitBounds(L.latLngBounds(latestMarkers.current.map((x) => [x.lat, x.lon] as [number, number])).pad(0.1), { maxZoom: 13 })
    setLmap({ map: m, layer: L.layerGroup().addTo(m) })
    return () => { m.remove(); setLmap(null) }
  }, [tileUrl, attribution])

  // Depends on the map instance too, so pins are redrawn when the map is rebuilt.
  useEffect(() => {
    if (!lmap) return
    const { map: m, layer } = lmap
    const draw = () => {
      const b = m.getBounds()
      const boxes = viewBoxes(b.getWest(), b.getSouth(), b.getEast(), b.getNorth())
      layer.clearLayers()
      const pins = buildPins(index, boxes, Math.round(m.getZoom()), (lat, lon, z) => m.flyTo([lat, lon], z, { duration: 0.5 }), onOpen)
      for (const p of pins) {
        const mk = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', iconSize: [p.size, p.size], iconAnchor: [p.size / 2, p.size / 2], html: pinHtml(p) }) })
        mk.on('click', p.onClick)
        layer.addLayer(mk)
      }
      onVisible(markers.filter((x) => inBoxes(boxes, x.lat, x.lon)))
    }
    draw()
    m.on('moveend', draw)
    return () => { m.off('moveend', draw) }
  }, [lmap, index, markers]) // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={el} className="absolute inset-0 z-0" />
}

// ---------- Google Maps ----------

type GoogleProps = ViewProps & { apiKey: string; mapId: string; mapType: string; onUseOsm: () => void }

function GoogleView({ markers, index, onOpen, onVisible, apiKey, mapId, mapType, onUseOsm }: GoogleProps) {
  const el = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<{ text: string; reload?: boolean } | null>(null)
  const latest = useRef({ index, markers, onOpen, onVisible, mapType })
  latest.current = { index, markers, onOpen, onVisible, mapType }
  const redraw = useRef<(() => void) | null>(null)
  const gmap = useRef<google.maps.Map | null>(null)

  useEffect(() => onGoogleAuthFailure(apiKey, () => setError({ text: googleKeyHelp() })), [apiKey])

  useEffect(() => {
    let cancelled = false
    let cleanup = () => {}
    const node = el.current
    setError(null)
    loadGoogleMaps(apiKey).then(({ maps, core }) => {
      if (cancelled || !el.current) return
      const map = new maps.Map(el.current, {
        mapTypeId: latest.current.mapType, mapId: mapId || undefined, minZoom: 2, gestureHandling: 'greedy', clickableIcons: false,
        streetViewControl: false, fullscreenControl: false, colorScheme: isDark() ? 'DARK' : 'LIGHT',
      })
      gmap.current = map
      const pins = new (pinLayerClass(maps))()
      pins.setMap(map)
      const b = new core.LatLngBounds()
      for (const x of latest.current.markers) b.extend({ lat: x.lat, lng: x.lon })
      map.fitBounds(b, 40)
      core.event.addListenerOnce(map, 'idle', () => { if ((map.getZoom() ?? 0) > 13) map.setZoom(13) })

      const draw = () => {
        const bounds = map.getBounds()
        if (!bounds) return
        const { index, markers, onOpen, onVisible } = latest.current
        const sw = bounds.getSouthWest(), ne = bounds.getNorthEast()
        // The view can straddle the date line; supercluster wants two boxes then.
        const boxes = viewBoxes(sw.lng(), sw.lat(), ne.lng(), ne.lat())
        const zoom = Math.round(map.getZoom() ?? 2)
        pins.setPins(buildPins(index, boxes, zoom, (lat, lng, z) => { map.panTo({ lat, lng }); map.setZoom(z) }, onOpen))
        onVisible(markers.filter((x) => bounds.contains({ lat: x.lat, lng: x.lon })))
      }
      redraw.current = draw
      const l = map.addListener('idle', draw)
      cleanup = () => { l.remove(); pins.setMap(null); redraw.current = null; gmap.current = null }
    }).catch((e: Error) => { if (!cancelled) setError({ text: e.message, reload: e instanceof KeyChangedError }) })
    // Google leaves its DOM in the container; clear it so a rebuilt map does not stack on the old one.
    return () => { cancelled = true; cleanup(); node?.replaceChildren() }
  }, [apiKey, mapId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { gmap.current?.setMapTypeId(mapType) }, [mapType])

  // New photos or a new index: redraw on the existing map.
  useEffect(() => { redraw.current?.() }, [index, markers])

  return (
    <>
      <div ref={el} className="absolute inset-0 z-0 bg-zinc-200 dark:bg-zinc-800" />
      {error && (
        <div className="absolute inset-0 z-[600] flex items-center justify-center bg-zinc-100/90 p-6 dark:bg-zinc-950/90">
          <div className="max-w-md rounded-xl bg-white p-5 text-sm shadow-lg dark:bg-zinc-900">
            <p className="mb-2 flex items-center gap-2 font-medium"><TriangleAlert className="size-5 text-amber-500" />Google Maps could not load</p>
            <p className="text-zinc-600 dark:text-zinc-400">{error.text}</p>
            <p className="mt-2 text-xs text-zinc-500">An admin can fix this in Admin &gt; Maps &amp; sharing.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {error.reload && <Button size="sm" variant="primary" onClick={() => location.reload()}><RefreshCw className="size-4" />Reload</Button>}
              <Button size="sm" onClick={onUseOsm}>Show OpenStreetMap instead</Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/** One overlay that holds every pin as plain HTML, so no Map ID or Advanced Markers are needed. */
function pinLayerClass(maps: google.maps.MapsLibrary) {
  type Placed = { pos: google.maps.LatLngLiteral; el: HTMLElement; size: number }
  return class PinLayer extends maps.OverlayView {
    root = document.createElement('div')
    placed: Placed[] = []
    onAdd() { this.root.style.position = 'absolute'; this.getPanes()?.overlayMouseTarget.appendChild(this.root) }
    onRemove() { this.root.remove() }
    setPins(pins: ReturnType<typeof buildPins>) {
      const holder = document.createElement('div')
      this.placed = pins.map((p) => {
        holder.innerHTML = pinHtml(p)
        const el = holder.firstElementChild as HTMLElement
        el.style.position = 'absolute'
        maps.OverlayView.preventMapHitsFrom(el)
        el.addEventListener('click', p.onClick)
        return { pos: { lat: p.lat, lng: p.lon }, el, size: p.size }
      })
      this.root.replaceChildren(...this.placed.map((p) => p.el))
      this.draw()
    }
    draw() {
      const pr = this.getProjection()
      if (!pr) return
      for (const p of this.placed) {
        const pt = pr.fromLatLngToDivPixel(p.pos)
        if (pt) { p.el.style.left = `${pt.x - p.size / 2}px`; p.el.style.top = `${pt.y - p.size / 2}px` }
      }
    }
  }
}
