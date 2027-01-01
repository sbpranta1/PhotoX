import { db, schema } from '../db'
import { decrypt, encrypt } from './crypto'

export const SECRET_MASK = '********'

export type BackupSettings = {
  enabled: boolean
  /** restic repository, e.g. /mnt/backup/photox, b2:bucket:photox, s3:s3.amazonaws.com/bucket, sftp:user@host:/path */
  repository: string
  password: string // secret
  /** Extra env for restic (B2_ACCOUNT_ID, B2_ACCOUNT_KEY, AWS_ACCESS_KEY_ID, ...). Secret values. */
  env: Record<string, string>
  schedule: { frequency: 'daily' | 'weekly'; time: string; weekday: number }
  retention: { keepDaily: number; keepWeekly: number; keepMonthly: number; keepYearly: number }
  includeDatabase: boolean
  includeThumbnails: boolean
}

export type HwAccel = 'none' | 'vaapi' | 'qsv' | 'nvenc' | 'amf' | 'v4l2m2m'

export type TranscodeSettings = {
  /** disabled: never; required: only videos browsers can't play; optimal: also shrink videos above the target resolution; all: every video */
  policy: 'disabled' | 'required' | 'optimal' | 'all'
  videoCodec: 'h264' | 'hevc'
  /** Target size of the shorter side in pixels, or 'original'. */
  resolution: '480' | '720' | '1080' | '1440' | '2160' | 'original'
  /** Quality: lower = better (CRF for software, QP/CQ for hardware). */
  quality: number
  preset: 'ultrafast' | 'superfast' | 'veryfast' | 'faster' | 'fast' | 'medium' | 'slow' | 'slower' | 'veryslow'
  /** e.g. "8M"; empty = no cap. */
  maxBitrate: string
  audioBitrate: string
  /** 0 = let ffmpeg decide. */
  threads: number
  /** Transcode jobs that run at the same time. */
  concurrency: number
  tonemap: 'hable' | 'reinhard' | 'mobius' | 'disabled'
  /** Hardware acceleration (Jellyfin-style). */
  accel: HwAccel
  /** VAAPI/QSV: render node such as /dev/dri/renderD128. NVENC: GPU index. */
  device: string
  /** Also decode on the GPU (faster; falls back automatically when the GPU can't decode the source). */
  hwDecode: boolean
  /** If the GPU encode fails, retry with the CPU. */
  fallbackToSoftware: boolean
}

export type MapProvider = 'osm' | 'google'
export type GoogleMapType = 'roadmap' | 'satellite' | 'hybrid' | 'terrain'
export type GoogleMapSettings = {
  /** Browser key for the Maps JavaScript API. It is sent to signed-in browsers by design, so protect it with an HTTP referrer restriction in Google Cloud. */
  apiKey: string
  /** Optional Map ID from Google Cloud (cloud styling, vector map). Empty = classic raster map. */
  mapId: string
  mapType: GoogleMapType
}

export type Settings = {
  server: { name: string; externalUrl: string }
  registration: { enabled: boolean; defaultQuotaBytes: number | null }
  auth: {
    passwordLoginEnabled: boolean
    mfaRequired: boolean
    sessionDays: number
    google: { enabled: boolean; clientId: string; clientSecret: string; autoLinkByEmail: boolean }
  }
  library: { trashRetentionDays: number }
  backup: BackupSettings
  transcode: TranscodeSettings
  map: {
    enabled: boolean
    /** osm: Leaflet with any XYZ tile server (OpenStreetMap by default). google: Google Maps JavaScript API. */
    provider: MapProvider
    tileUrl: string
    attribution: string
    google: GoogleMapSettings
  }
  geocoding: { enabled: boolean; dataset: 'cities500' | 'cities1000' | 'cities5000' | 'cities15000' }
  faces: FaceSettings
  smart: SmartSettings
  create: CreateSettings
  /** duoEnabled: let two people pair their libraries (see lib/duo.ts). */
  sharing: { publicLinksEnabled: boolean; maxLinkDays: number | null; duoEnabled: boolean }
  security: SecuritySettings
  import: ImportSettings
  /** Who runs this server, shown publicly in the Privacy Policy and Terms (/privacy, /terms). Empty = generic wording. */
  legal: { operatorName: string; contactEmail: string }
}

/**
 * Face grouping ("People"). Off until an admin turns it on, because it is the one feature that needs a
 * model: two small ONNX files are downloaded to the data folder on enable (see media/faces/models.ts).
 * Everything still happens on this server - no picture, face or descriptor is ever sent anywhere.
 */
export type FaceSettings = {
  enabled: boolean
}

/**
 * Smart search: find photos by what is in them ("beach", "food", "screenshot") and spot look-alike photos
 * that are not byte-for-byte copies. Off until an admin turns it on, because it needs the CLIP model
 * (about 420 MB, downloaded once to the data folder, see media/smart/models.ts). Runs on this server only.
 * gpu: try the NVIDIA GPU (CUDA) first; falls back to the CPU when this build cannot use it.
 */
export type SmartSettings = {
  enabled: boolean
  gpu: boolean
}

/**
 * The Create tab: collages, movies, animations, cinematic photos and remixes, all rendered on this server.
 * enabled: show the Create tab at all. ai: the two features that need models (cinematic photos need a depth
 * model, three of the remix styles need style models; about 50 MB together, downloaded once on enable,
 * see media/create/models.ts). Collages, movies, animations and the Pencil/Watercolor remixes need no model.
 */
export type CreateSettings = {
  enabled: boolean
  ai: boolean
}

export type ImportSettings = {
  /**
   * Let people import archives the admin dropped on the server instead of uploading them (a 2 TB Takeout
   * over a home connection is days of uploading). Off by default: it hands anyone with an account a
   * reader for one server folder, so the admin has to choose it on purpose.
   */
  folderEnabled: boolean
  /** The one folder that may be read, with a per-user subfolder inside it. Empty = <dataDir>/import. */
  folderPath: string
}

export type SecuritySettings = {
  /** off: no scanning. warn: scan, keep the file but log a warning. enforce: refuse infected files, and refuse uploads when the scanner is down. */
  virusScan: 'off' | 'warn' | 'enforce'
  /** Scan at most this many MB of each file (clamd's StreamMaxLength must be at least this; ClamAV can't scan past 4 GB). */
  scanMaxMB: number
  /** Photos with more pixels than this are refused (decompression-bomb guard). In megapixels. */
  maxImageMegapixels: number
}

export const defaultSettings: Settings = {
  server: { name: 'PhotoX', externalUrl: '' },
  registration: { enabled: false, defaultQuotaBytes: null },
  auth: {
    passwordLoginEnabled: true,
    mfaRequired: false,
    sessionDays: 90,
    google: { enabled: false, clientId: '', clientSecret: '', autoLinkByEmail: true },
  },
  library: { trashRetentionDays: 30 },
  backup: {
    enabled: false,
    repository: '',
    password: '',
    env: {},
    schedule: { frequency: 'daily', time: '03:00', weekday: 0 },
    retention: { keepDaily: 7, keepWeekly: 4, keepMonthly: 12, keepYearly: 3 },
    includeDatabase: true,
    includeThumbnails: false,
  },
  transcode: {
    policy: 'required', videoCodec: 'h264', resolution: '1080', quality: 23, preset: 'medium', maxBitrate: '', audioBitrate: '128k',
    threads: 0, concurrency: 1, tonemap: 'hable', accel: 'none', device: '/dev/dri/renderD128', hwDecode: true, fallbackToSoftware: true,
  },
  map: {
    enabled: true,
    tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    provider: 'osm',
    google: { apiKey: '', mapId: '', mapType: 'roadmap' },
  },
  geocoding: { enabled: true, dataset: 'cities1000' },
  faces: { enabled: false },
  smart: { enabled: false, gpu: false },
  create: { enabled: true, ai: false },
  sharing: { publicLinksEnabled: true, maxLinkDays: null, duoEnabled: true },
  // Scanning is on (warn) by default whenever a ClamAV scanner is configured, as in docker-compose.yml.
  security: { virusScan: process.env.CLAMAV_HOST?.trim() ? 'warn' : 'off', scanMaxMB: 2000, maxImageMegapixels: 250 },
  import: { folderEnabled: false, folderPath: '' },
  legal: { operatorName: '', contactEmail: '' },
}

type Section = keyof Settings
let cache: Settings | null = null
/** Forget the decrypted settings (vault locked, or secrets re-encrypted). */
export const clearSettingsCache = () => { cache = null }

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
function deepMerge<T>(base: T, patch: any): T {
  if (!isObj(base) || !isObj(patch)) return (patch === undefined ? base : patch) as T
  const out: any = { ...base }
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) && isObj(out[k]) && k !== 'env' ? deepMerge(out[k], v) : v
  return out
}

// Secret fields are encrypted at rest and masked when sent to the admin UI.
const secretPaths: [Section, string[]][] = [
  ['auth', ['google', 'clientSecret']],
  ['backup', ['password']],
]

function mapSecrets(s: Settings, fn: (v: string) => string): Settings {
  const out = structuredClone(s)
  for (const [section, path] of secretPaths) {
    let o: any = out[section]
    for (const p of path.slice(0, -1)) o = o[p]
    const leaf = path[path.length - 1]
    if (o[leaf]) o[leaf] = fn(o[leaf])
  }
  out.backup.env = Object.fromEntries(Object.entries(out.backup.env).map(([k, v]) => [k, v ? fn(v) : v]))
  return out
}

export async function getSettings(): Promise<Settings> {
  if (cache) return cache
  const stored = await db.select().from(schema.settings)
  let s = structuredClone(defaultSettings)
  for (const row of stored) if (row.key in s) (s as any)[row.key] = deepMerge((s as any)[row.key], row.value)
  cache = mapSecrets(s, decrypt)
  return cache
}

/** Apply a partial update. Masked secret values keep the existing secret. */
export async function updateSettings(patch: Partial<{ [K in Section]: any }>): Promise<Settings> {
  const current = await getSettings()
  const next = structuredClone(current)
  for (const [section, value] of Object.entries(patch) as [Section, any][]) {
    if (!(section in next) || value === undefined) continue
    ;(next as any)[section] = deepMerge(next[section], value)
  }
  // restore masked secrets
  for (const [section, path] of secretPaths) {
    let n: any = next[section], c: any = current[section]
    for (const p of path.slice(0, -1)) { n = n[p]; c = c[p] }
    const leaf = path[path.length - 1]
    if (n[leaf] === SECRET_MASK) n[leaf] = c[leaf]
  }
  for (const [k, v] of Object.entries(next.backup.env)) if (v === SECRET_MASK) next.backup.env[k] = current.backup.env[k] ?? ''

  const encrypted = mapSecrets(next, encrypt)
  for (const section of Object.keys(patch) as Section[]) {
    if (!(section in next)) continue
    await db.insert(schema.settings).values({ key: section, value: encrypted[section] })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: encrypted[section], updatedAt: new Date() } })
  }
  cache = next
  return next
}

export const maskedSettings = (s: Settings): Settings => mapSecrets(s, () => SECRET_MASK)
