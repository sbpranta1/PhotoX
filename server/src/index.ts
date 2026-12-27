import { config } from './config'
import { closeDb, dbKind, initDb } from './db'
import { createApp } from './app'
import { locationPaths, wireVault } from './boot'
import { stopWorkers } from './jobs/queue'
import * as vault from './lib/vault'
import { closeDisk, diskEnabled, openDisk } from './lib/disk'
import { access, constants, mkdir } from 'node:fs/promises'

// The container runs as an ordinary user (uid 1000): say how to fix folder ownership instead of a stack trace.
for (const dir of [config.dataDir, config.defaultLibraryPath, config.cacheDir, config.plainTmpDir]) {
  try {
    await mkdir(dir, { recursive: true })
    await access(dir, constants.W_OK)
  } catch (e: any) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '?'
    console.error(`[startup] PhotoX (user id ${uid}) cannot write to ${dir} (${e?.code ?? e?.message ?? e}).\n` +
      `  On the server run:  sudo chown -R ${uid}:${uid} <the host folder mounted there>  (for example /srv/photox/data and /srv/photox/library)`)
    process.exit(1)
  }
}

let dbOpen = false
async function openDbWithRetry(waitMs: number) {
  const until = Date.now() + waitMs
  for (;;) {
    try { await initDb(); dbOpen = true; return } catch (e: any) {
      await closeDb().catch(() => {})
      if (Date.now() > until) throw Object.assign(new Error(`The database did not start after the disk was opened (${e?.code ?? e?.message ?? e})`), { cause: e })
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

if (diskEnabled()) {
  // The database lives on a volume that only opens with a key from the vault: nothing touches it while sealed.
  vault.onUnlocked(async () => {
    const how = await openDisk(vault.subkey('disk'))
    console.log(`[disk] database disk: ${how}`)
    if (dbOpen) return
    try {
      await openDbWithRetry(config.diskDbWaitMs)
    } catch (e) {
      await closeDisk() // sealed again, so the disk goes back to closed
      throw e
    }
  })
} else {
  await initDb()
  dbOpen = true
}
if (dbKind === 'pglite') console.warn('[db] DATABASE_URL not set: using embedded dev database (PGlite). Use PostgreSQL in production.')
wireVault()
if (diskEnabled()) {
  // Registered after wireVault, so jobs stop before the database goes away.
  vault.onLocked(async () => {
    if (dbOpen) { dbOpen = false; await closeDb().catch(() => {}) }
    await closeDisk()
  })
}
await vault.loadVault(diskEnabled() ? [config.defaultLibraryPath] : await locationPaths())

const app = createApp()
const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  // Single-request uploads up to this size; big videos through Cloudflare use the resumable /uploads API.
  maxRequestBodySize: config.maxUploadBytes,
  idleTimeout: 255,
  fetch: (req, srv) => app.fetch(req, { server: srv }),
})
console.log(`PhotoX ${config.version} listening on http://${server.hostname}:${server.port}  (API docs: /api/docs)`)

if (config.devPassphrase) {
  // Development convenience only (ignored when NODE_ENV=production).
  if (vault.state() === 'uninitialized') {
    const { recoveryKey } = await vault.setup(config.devPassphrase, 'Development passphrase')
    console.log(`[vault] created with PHOTOX_DEV_PASSPHRASE. Recovery key: ${recoveryKey}`)
  } else {
    const r = await vault.unlock(config.devPassphrase)
    console.log(r.ok ? '[vault] unlocked with PHOTOX_DEV_PASSPHRASE' : '[vault] PHOTOX_DEV_PASSPHRASE did not unlock the vault')
  }
}
if (vault.state() === 'uninitialized') {
  console.log('')
  console.log('  New server: open the web page and choose a vault passphrase.')
  console.log(`  One-time setup code: ${vault.setupCodeFor()}`)
  console.log('')
} else if (vault.state() === 'sealed') {
  console.log('[vault] sealed: open the web page and type the passphrase to start PhotoX')
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    console.log(`\n${sig} received, shutting down`)
    stopWorkers()
    await vault.lock()
    server.stop()
    if (dbOpen) await closeDb().catch(() => {})
    process.exit(0)
  })
}
