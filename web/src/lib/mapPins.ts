import Supercluster from 'supercluster'
import { thumbUrl } from '../api/client'

export type PinProps = { id: string; takenAt: string; type: 'image' | 'video' }
export type Pin = { key: string; lat: number; lon: number; thumbId: string; count: number; size: number; onClick: () => void }
/** west, south, east, north */
export type BBox = [number, number, number, number]

export const MAX_CLUSTER_ZOOM = 17

const wrapLng = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180

/**
 * Boxes for a view, in -180..180. A view that crosses the date line becomes two boxes;
 * one wider than the world (Leaflet with worldCopyJump can report that) becomes the whole world.
 */
export function viewBoxes(west: number, south: number, east: number, north: number): BBox[] {
  const s = Math.max(-85, south), n = Math.min(85, north)
  if (east - west >= 360) return [[-180, s, 180, n]]
  const w = wrapLng(west), e = wrapLng(east)
  return w <= e ? [[w, s, e, n]] : [[w, s, 180, n], [-180, s, e, n]]
}

export const inBoxes = (boxes: BBox[], lat: number, lon: number) =>
  boxes.some(([w, s, e, n]) => lat >= s && lat <= n && lon >= w && lon <= e)

export function pinHtml(p: Pick<Pin, 'thumbId' | 'count' | 'size'>) {
  const badge = p.count > 1 ? `<span>${p.count > 999 ? Math.round(p.count / 1000) + 'k' : p.count}</span>` : ''
  return `<div class="px-map-pin" style="width:${p.size}px;height:${p.size}px;background-image:url('${thumbUrl(p.thumbId)}')">${badge}</div>`
}

/**
 * Turn the clusters in view into pins. Same behaviour for every map provider:
 * clicking a cluster zooms in, and at street level it opens all of its photos.
 */
export function buildPins(
  index: Supercluster<PinProps>, boxes: BBox[], zoom: number,
  zoomTo: (lat: number, lon: number, zoom: number) => void,
  open: (items: PinProps[]) => void,
): Pin[] {
  const pins: Pin[] = []
  for (const box of boxes) {
    for (const c of index.getClusters(box, zoom)) {
      const [lon, lat] = c.geometry.coordinates as [number, number]
      const p = c.properties as PinProps & { cluster?: boolean; cluster_id?: number; point_count?: number }
      if (p.cluster) {
        const id = p.cluster_id!
        const first = index.getLeaves(id, 1)[0]?.properties
        pins.push({
          key: `c${id}`, lat, lon, thumbId: first?.id ?? '', count: p.point_count!, size: 60,
          onClick: () => {
            const z = index.getClusterExpansionZoom(id)
            if (z > MAX_CLUSTER_ZOOM || zoom >= MAX_CLUSTER_ZOOM) open(index.getLeaves(id, Infinity).map((l) => l.properties))
            else zoomTo(lat, lon, Math.min(z, 18))
          },
        })
      } else {
        pins.push({ key: p.id, lat, lon, thumbId: p.id, count: 1, size: 48, onClick: () => open([p]) })
      }
    }
  }
  return pins
}
