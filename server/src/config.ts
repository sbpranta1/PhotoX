import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'

const env = process.env
const isProd = env.NODE_ENV === 'production'
const dataDir = resolve(env.PHOTOX_DATA_DIR ?? './data')
// Not fatal here: index.ts checks that the folder is writable and explains how to fix it.
try { mkdirSync(dataDir, { recursive: true }) } catch {}

/**
 * Before v0.5 secrets were encrypted with APP_SECRET. Since then every key comes from the vault
 * (lib/vault.ts) and APP_SECRET is only needed once, to upgrade values written by an older version.
 */
function loadSecret(): string {
  if (env.APP_SECRET && env.APP_SECRET.length >= 32) return env.APP_SECRET
  // Older dev installs kept it next to the dev database. New installs never create one.
  const file = join(dataDir, '.app-secret')
  if (!isProd && existsSync(file)) return readFileSync(file, 'utf8').trim()
  return ''
}

export const config = {
  version: '0.7.1',
  isProd,
  port: Number(env.PORT ?? 3000),
  /** Loopback by default: reach it through the Cloudflare tunnel or a reverse proxy, never directly. */
  host: env.HOST ?? '127.0.0.1',
  /** postgres://... ; empty = embedded PGlite (development only) */
  databaseUrl: env.DATABASE_URL ?? '',
  dataDir,
  /** Created as the first storage location on first boot. */
  defaultLibraryPath: resolve(env.PHOTOX_LIBRARY_DIR ?? join(dataDir, 'library')),
  appSecret: loadSecret(),
  /** Re-downloadable data (map place names). Safe to delete. */
  cacheDir: resolve(env.PHOTOX_CACHE_DIR ?? join(dataDir, 'cache')),
  webDist: resolve(env.WEB_DIST ?? '../web/dist'),
  maxUploadBytes: Number(env.MAX_UPLOAD_BYTES ?? 20 * 1024 ** 3),
  workerConcurrency: Math.max(1, Number(env.WORKER_CONCURRENCY ?? 2)),
  /** Trust X-Forwarded-For / X-Forwarded-Proto. Only enable when every request comes through a reverse proxy (Caddy). */
  trustProxy: env.TRUST_PROXY === 'true',
  /** Use Cloudflare's CF-Connecting-IP header for the client address (only honoured from loopback/private peers). */
  trustCloudflare: env.TRUST_CLOUDFLARE === 'true',
  /**
   * Who may send CF-Connecting-IP: comma-separated IPs or host names (docker-compose.yml sets "cloudflared").
   * Empty = any loopback or private address (fine for development, too loose for a LAN).
   */
  trustedProxies: (env.TRUSTED_PROXIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  /**
   * Scratch space for the few things that must exist as a plain file for a moment (a video being transcoded).
   * Point it at a tmpfs (RAM) if you can spare the memory. Swept on every start.
   */
  plainTmpDir: resolve(env.PHOTOX_TMP_DIR ?? join(dataDir, 'tmp')),
  /**
   * Largest original (in bytes) that is loaded into memory to make thumbnails. Photos above it are still
   * stored, shown and downloadable, they just get no thumbnail. Default 1 GiB; raise it only with plenty of RAM.
   */
  maxDecodeBytes: Math.max(16, Number(env.PHOTOX_MAX_DECODE_MB ?? 1024) || 1024) * 1024 * 1024,
  /** Development only: unlock the vault at startup with this passphrase. Ignored in production. */
  devPassphrase: isProd ? '' : (env.PHOTOX_DEV_PASSPHRASE ?? ''),
  /**
   * Encrypted database disk (deploy/host/photox-disk). When set, the database is only opened after the vault
   * is unlocked: the server hands the host helper a key derived from the vault, and the helper opens the LUKS
   * volume and starts PostgreSQL. A unix socket path, or tcp://host:port for tests.
   */
  diskSocket: env.PHOTOX_DISK_SOCKET ?? '',
  /** How long to wait for PostgreSQL after the disk is opened. */
  diskDbWaitMs: Number(env.PHOTOX_DISK_DB_WAIT_MS ?? 75_000),
}
