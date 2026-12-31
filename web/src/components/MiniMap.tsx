import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

const PIN = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="36" viewBox="0 0 28 36"><path d="M14 0C6.3 0 0 6.1 0 13.7 0 24 14 36 14 36s14-12 14-22.3C28 6.1 21.7 0 14 0z" fill="#ea4335"/><circle cx="14" cy="13.5" r="5" fill="#fff"/></svg>'

/**
 * A small still map with one pin, for the photo info panel. Built with Leaflet on the admin's tile
 * server (the same tiles as the Map page); clicking it opens the spot on OpenStreetMap.
 * Loaded lazily so Leaflet stays out of the main bundle.
 */
export default function MiniMap({ lat, lon, tileUrl, attribution, href }: { lat: number; lon: number; tileUrl: string; attribution: string; href: string }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!el.current) return
    const m = L.map(el.current, {
      center: [lat, lon], zoom: 12, zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false,
      boxZoom: false, keyboard: false, touchZoom: false,
    })
    L.tileLayer(tileUrl, { attribution, maxZoom: 19 }).addTo(m)
    L.marker([lat, lon], { interactive: false, icon: L.divIcon({ className: '', html: PIN, iconSize: [28, 36], iconAnchor: [14, 36] }) }).addTo(m)
    m.on('click', () => window.open(href, '_blank', 'noopener'))
    // The panel can still be sliding in when the map is built; measure again once it has its size.
    const t = setTimeout(() => m.invalidateSize(), 250)
    return () => { clearTimeout(t); m.remove() }
  }, [lat, lon, tileUrl, attribution, href])
  return <div ref={el} role="link" aria-label="Open in OpenStreetMap" className="relative isolate z-0 h-48 w-full cursor-pointer overflow-hidden rounded-xl" />
}
