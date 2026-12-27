/**
 * Reading the metadata that travels next to imported media: Google Takeout's JSON sidecars and Apple's
 * "Photo Details" CSVs. Pure functions over strings and names, so every quirk below is unit-testable
 * (scripts/unit-import.ts) without an archive.
 *
 * Both exports are messy in ways that change between years and languages, so the rule throughout is:
 * recognise by shape, never by one English name, and fall back to EXIF when a field is missing.
 */

/** What a sidecar (or CSV row) says about one photo. Everything is optional: EXIF usually knows better. */
export type SidecarMeta = {
  /** photoTakenTime / originalCreationDate, ms since epoch. Only used when EXIF has no date. */
  takenAtMs?: number
  latitude?: number
  longitude?: number
  description?: string
  favorite?: boolean
  /** Google "archived", Apple "hidden": into the archive, not the Locked folder. */
  archived?: boolean
  /** In the bin / Recently Deleted: not imported at all. */
  trashed?: boolean
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)
const yes = (v: unknown) => v === true || (typeof v === 'string' && /^(y|yes|true|1)$/i.test(v.trim()))

// ---------------------------------------------------------------- Google Takeout

/**
 * A sidecar names the media file it belongs to, but the name has been through two manglings:
 *
 *   IMG_1234.jpg.json                              the plain form
 *   IMG_1234.jpg.supplemental-metadata.json        since 2024
 *   IMG_20190101_123456789.jpg.supplemental-metad.json   cut to ~51 characters, anywhere in the suffix
 *   IMG_1234.jpg(1).json                           the "(1)" of IMG_1234(1).jpg moved to the end
 *
 * This strips the suffix (including every truncation of it) and moves the duplicate marker back, giving
 * the media file name the sidecar is about. The name may itself be cut short, so callers match on a
 * prefix when there is no exact hit.
 */
export function sidecarTarget(sidecarName: string): { name: string; truncated: boolean } | null {
  let s = sidecarName.replace(/\.json$/i, '')
  if (s === sidecarName) return null
  let dup = ''
  const d = s.match(/\((\d+)\)$/)
  if (d) { dup = `(${d[1]})`; s = s.slice(0, -d[0].length) }
  // "supplemental-metadata" cut off at any point, so match the longest prefix of it that is there.
  const SUP = 'supplemental-metadata'
  const m = s.match(/\.([a-z-]{1,21})$/i)
  let truncated = false
  if (m && SUP.startsWith(m[1]!.toLowerCase())) {
    truncated = m[1]!.length < SUP.length
    s = s.slice(0, -m[0].length)
  }
  if (!s) return null
  // The base can be cut too: "IMG_1234.jp" instead of "IMG_1234.jpg".
  const dot = s.lastIndexOf('.')
  const name = dot > 0 ? `${s.slice(0, dot)}${dup}${s.slice(dot)}` : `${s}${dup}`
  return { name, truncated: truncated || dot <= 0 }
}

/**
 * Localised "-edited" copies. Google writes the original and an edited copy side by side, sharing one
 * sidecar; the edited copy is skipped by default so a library does not double in size.
 */
const EDITED = ['edited', 'bearbeitet', 'modifie', 'modifié', 'modificato', 'editado', 'editada', 'bewerkt',
  'redigerad', 'muokattu', 'edytowane', 'upravene', 'upraveno', 'duzenlendi', 'düzenlendi', 'redigert', 'redigeret']

/** The original's name if this is an edited copy, else null. */
export function editedOriginal(filename: string): string | null {
  const dot = filename.lastIndexOf('.')
  const stem = dot > 0 ? filename.slice(0, dot) : filename
  const ext = dot > 0 ? filename.slice(dot) : ''
  const m = stem.match(/-([^-]+)$/)
  if (!m) return null
  const word = m[1]!.toLowerCase().replace(/\s+/g, '')
  return EDITED.includes(word) ? stem.slice(0, -m[0].length) + ext : null
}

/** "Metadaten.json", "metadonnees.json", "metadata(1).json": the file that makes a folder an album. */
export const isAlbumMetadata = (name: string) => /^met(a|adata|adaten|adonnees|adonnées|adatos|adati|aandaten|adados)?(\(\d+\))?\.json$/i.test(name)

/**
 * What a folder inside "Google Photos" is. Year folders ("Photos from 2019" in any language, which is why
 * this looks at the trailing year rather than the word) are the library itself, not albums.
 */
export function folderRole(name: string, hasAlbumMetadata: boolean): 'year' | 'archive' | 'trash' | 'album' {
  const n = name.trim().toLowerCase()
  if (/\b(19|20)\d{2}$/.test(n) && !hasAlbumMetadata) return 'year'
  if (/^(archive|archiv|archivo|archives|archivio|arquivo|arkiv|arsip|アーカイブ|보관처리된 항목|архив)/.test(n)) return 'archive'
  if (/^(trash|bin|papierkorb|papelera|corbeille|cestino|lixeira|prullenbak|papperskorg|kosz|koš|ゴミ箱|휴지통|корзина)/.test(n)) return 'trash'
  return 'album'
}

/** Takeout's per-photo JSON. Unknown shapes return null rather than throwing. */
export function parsePhotoSidecar(text: string): SidecarMeta | null {
  let j: any
  try { j = JSON.parse(text) } catch { return null }
  if (!j || typeof j !== 'object') return null
  const meta: SidecarMeta = {}
  const ts = num(j.photoTakenTime?.timestamp) ?? num(j.creationTime?.timestamp)
  if (ts && ts > 0) meta.takenAtMs = ts * 1000
  // geoDataExif is the camera's own reading; geoData may have been set by hand in Google Photos.
  for (const g of [j.geoDataExif, j.geoData]) {
    const lat = num(g?.latitude), lon = num(g?.longitude)
    if (lat !== undefined && lon !== undefined && !(lat === 0 && lon === 0)) { meta.latitude = lat; meta.longitude = lon; break }
  }
  const desc = typeof j.description === 'string' ? j.description.trim() : ''
  if (desc) meta.description = desc.slice(0, 2000)
  if (j.favorited !== undefined) meta.favorite = yes(j.favorited)
  if (j.archived !== undefined) meta.archived = yes(j.archived)
  if (j.trashed !== undefined) meta.trashed = yes(j.trashed)
  return meta
}

/** An album folder's metadata.json: its title and description. */
export function parseAlbumMetadata(text: string): { title?: string; description?: string } | null {
  let j: any
  try { j = JSON.parse(text) } catch { return null }
  if (!j || typeof j !== 'object') return null
  const title = typeof j.title === 'string' ? j.title.trim() : ''
  const description = typeof j.description === 'string' ? j.description.trim() : ''
  return { title: title ? title.slice(0, 200) : undefined, description: description ? description.slice(0, 2000) : undefined }
}

// ---------------------------------------------------------------- Apple data copy

/** RFC 4180 rows, tolerating quotes, embedded commas/newlines and a UTF-8 BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const s = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else cell += ch
      continue
    }
    if (ch === '"') { quoted = true; continue }
    if (ch === ',') { row.push(cell); cell = ''; continue }
    if (ch === '\r') continue
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue }
    cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * Apple writes the creation date differently depending on the year and the account's language, so this
 * takes the few shapes seen in real exports and gives up (undefined) on anything else, leaving EXIF to
 * decide. Values without a zone are read as UTC: being a few hours out beats being years out.
 */
export function parseAppleDate(v: string | undefined): number | undefined {
  const s = (v ?? '').trim()
  if (!s || /^(null|n\/a|-)$/i.test(s)) return undefined
  // "2024-12-26 22:33:21 UTC" / ISO 8601
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/)
  if (iso) {
    const off = s.match(/([+-]\d{2}):?(\d{2})$/)
    const base = Date.UTC(+iso[1]!, +iso[2]! - 1, +iso[3]!, +iso[4]!, +iso[5]!, +(iso[6] ?? 0))
    const mins = off ? (off[0]!.startsWith('-') ? -1 : 1) * (+off[1]!.slice(1) * 60 + +off[2]!) : 0
    return base - mins * 60_000
  }
  // "December 26, 2024 10:33:21 PM UTC" / "Dec 26, 2024 22:33:21"
  const en = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i)
  if (en) {
    const mi = MONTHS.indexOf(en[1]!.slice(0, 3).toLowerCase())
    if (mi < 0) return undefined
    let h = +(en[4] ?? 0)
    const ap = en[7]?.toUpperCase()
    if (ap === 'PM' && h < 12) h += 12
    if (ap === 'AM' && h === 12) h = 0
    return Date.UTC(+en[3]!, mi, +en[2]!, h, +(en[5] ?? 0), +(en[6] ?? 0))
  }
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : undefined
}

const headerKey = (h: string) => h.trim().toLowerCase().replace(/[^a-z]/g, '')

/**
 * "Photo Details.csv": one row per photo, columns in any order and not always all there. Names are the
 * key, lower-cased, because that is all that ties a row to a file in Photos/.
 */
export function parsePhotoDetailsCsv(text: string): Map<string, SidecarMeta> {
  const rows = parseCsv(text)
  const out = new Map<string, SidecarMeta>()
  if (rows.length < 2) return out
  const head = rows[0]!.map(headerKey)
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h))
  const iName = col('imgname', 'filename', 'name', 'originalfilename')
  if (iName < 0) return out
  const iFav = col('favorite', 'favourite', 'isfavorite')
  const iHidden = col('hidden', 'ishidden')
  const iDeleted = col('deleted', 'isdeleted', 'recentlydeleted')
  const iDate = col('originalcreationdate', 'creationdate', 'datecreated', 'importdate')
  for (const r of rows.slice(1)) {
    const name = (r[iName] ?? '').trim()
    if (!name) continue
    const meta: SidecarMeta = {}
    if (iFav >= 0) meta.favorite = yes(r[iFav])
    if (iHidden >= 0) meta.archived = yes(r[iHidden])
    if (iDeleted >= 0) meta.trashed = yes(r[iDeleted])
    if (iDate >= 0) {
      const t = parseAppleDate(r[iDate])
      if (t !== undefined) meta.takenAtMs = t
    }
    out.set(name.toLowerCase(), meta)
  }
  return out
}

/** An album CSV lists the image names in one album; the album's title is the file's own name. */
export function parseAlbumCsv(text: string): string[] {
  const rows = parseCsv(text)
  if (!rows.length) return []
  const head = rows[0]!.map(headerKey)
  const iName = head.findIndex((h) => ['imgname', 'filename', 'name', 'originalfilename'].includes(h))
  const names = iName >= 0 ? rows.slice(1).map((r) => (r[iName] ?? '').trim()) : rows.map((r) => (r[0] ?? '').trim())
  return [...new Set(names.filter((n) => n && /\.[a-z0-9]{2,5}$/i.test(n)))]
}

/** "Photo Details-1.csv", "Photo details.csv", "Fotodetails.csv": the per-library CSV, not an album's. */
export const isPhotoDetailsCsv = (name: string) => /^(photo[ _-]?details|foto[ _-]?details)(\s*[-_]?\s*\d+)?\.csv$/i.test(name.trim())

/** "Recently Deleted" in the languages Apple ships, so those files are skipped wholesale. */
export const isDeletedFolder = (name: string) =>
  /^(recently[ _-]?deleted|zuletzt[ _-]?gel|supprim|eliminad|eliminat|recentemente|onlangs|nyligen|最近削除|최근 삭제|недавно)/i.test(name.trim())
