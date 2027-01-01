/**
 * What happens when the vault opens and closes.
 *
 * While sealed the server only answers /api/vault/*, /api/server/ping and /api/server/info. Unlocking runs
 * onVaultUnlocked: it checks the database belongs to this vault, does the one-off upgrade of a library from
 * before v0.5, then starts the background workers. Locking stops them and forgets every key.
 */
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { config } from './config'
import { db, schema } from './db'
import { allowLegacySecrets, reencrypt, upgradeTokenHash } from './lib/crypto'
import { apiKeySeal, inviteSeal, linkSeal, sealUser, sessionSeal, setViolationHandler } from './lib/integrity'
import { revokeAll } from './lib/plainserve'
import { clearSettingsCache, getSettings, updateSettings } from './lib/settings'
import { ensureDefaultLocation, getLocations, invalidateLocations } from './lib/storage'
import { allowPlaintext } from './lib/stored'
import { readMarker, writeMarker } from './lib/marker'
import { writeSystemPublicKey } from './lib/sysbundle'
import * as vault from './lib/vault'
import { registerHandlers } from './jobs/handlers'
import { invalidateSmartIndex } from './media/smart'
import { releaseSmartEngine } from './media/smart/engine'
import { enqueue, hasActiveJob, startWorkers, stopWorkers } from './jobs/queue'
import { startScheduler } from './jobs/scheduler'
import { stopAllStreams } from './media/stream'
import { videosWithoutClip } from './media/clip'
import { ffmpegPath } from './media/video'

export { readMarker, writeMarker, type VaultMarker } from './lib/marker'

/** Storage location folders, readable while sealed (only paths, no secrets). */
export async function locationPaths(): Promise<string[]> {
  try { return (await db.select({ path: schema.storageLocations.path }).from(schema.storageLocations)).map((r) => r.path) } catch { return [] }
}

/**
 * One-off upgrade of everything written before the vault existed: secrets re-encrypted with the vault key,
 * token hashes keyed, and every security-relevant row sealed. Only runs right after the vault is created
 * (or when adopting a database explicitly), never on a normal unlock, so rows planted in the database later
 * are never blessed.
 */
async function upgradeLegacy() {
  allowLegacySecrets(true)
  try {
    clearSettingsCache()
    const s = await getSettings()
    await updateSettings({ auth: s.auth, backup: s.backup })
    const keyed = (h: string) => (h.startsWith('h1:') ? h : upgradeTokenHash(h))
    for (const u of await db.select().from(schema.users)) {
      const next = { ...u, mfaSecret: reencrypt(u.mfaSecret) }
      await db.update(schema.users).set({ mfaSecret: next.mfaSecret, integrity: sealUser(next) }).where(eq(schema.users.id, u.id))
    }
    for (const r of await db.select().from(schema.sessions)) {
      const tokenHash = keyed(r.tokenHash)
      await db.update(schema.sessions).set({ tokenHash, seal: sessionSeal({ ...r, tokenHash }) }).where(eq(schema.sessions.id, r.id))
    }
    for (const r of await db.select().from(schema.apiKeys)) {
      const keyHash = keyed(r.keyHash)
      await db.update(schema.apiKeys).set({ keyHash, seal: apiKeySeal({ ...r, keyHash }) }).where(eq(schema.apiKeys.id, r.id))
    }
    for (const r of await db.select().from(schema.invites)) {
      const tokenHash = keyed(r.tokenHash)
      await db.update(schema.invites).set({ tokenHash, seal: inviteSeal({ ...r, tokenHash }) }).where(eq(schema.invites.id, r.id))
    }
    for (const r of await db.select().from(schema.sharedLinks)) {
      const tokenHash = keyed(r.tokenHash)
      await db.update(schema.sharedLinks).set({ tokenHash, tokenEnc: reencrypt(r.tokenEnc)!, seal: linkSeal({ ...r, tokenHash }) }).where(eq(schema.sharedLinks.id, r.id))
    }
    for (const r of await db.select().from(schema.recoveryCodes)) {
      if (!r.codeHash.startsWith('h1:')) await db.update(schema.recoveryCodes).set({ codeHash: upgradeTokenHash(r.codeHash) }).where(eq(schema.recoveryCodes.id, r.id))
    }
  } finally {
    allowLegacySecrets(false)
    clearSettingsCache()
  }
}

async function sweepTmp() {
  try {
    for (const name of await readdir(config.plainTmpDir)) await rm(join(config.plainTmpDir, name), { recursive: true, force: true })
  } catch {}
  // Before 0.5.0 the scratch folder was /data/tmp on disk: remove anything a crash left there.
  const legacy = join(config.dataDir, 'tmp')
  if (legacy !== config.plainTmpDir) await rm(legacy, { recursive: true, force: true }).catch(() => {})
}

let handlersRegistered = false

export async function onVaultUnlocked({ firstTime }: vault.UnlockInfo) {
  const id = vault.vaultId()!
  let marker = await readMarker()
  if (marker && marker.id !== id) {
    throw new Error('This database belongs to a different vault. Put back the vault.json that was used with it (a copy named .photox-vault.json is kept in every storage folder).')
  }
  if (!marker) {
    const adopt = process.env.PHOTOX_ADOPT_DATABASE === '1'
    // An empty database (for example when the very first start after setup failed half way) has nothing to
    // adopt. One with users but no marker was not made with this vault, so it needs the explicit opt-in.
    const [{ users }] = await db.select({ users: sql<number>`count(*)::int` }).from(schema.users)
    if (!firstTime && !adopt && users > 0) {
      throw new Error('This database has no record of the vault. If you restored a database backup from before v0.5, start once with PHOTOX_ADOPT_DATABASE=1.')
    }
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.assets)
    marker = { id, secretsUpgraded: false, filesEncrypted: n === 0 }
    await writeMarker(marker)
  }
  if (!marker.secretsUpgraded) {
    await upgradeLegacy()
    marker = { ...marker, secretsUpgraded: true }
    await writeMarker(marker)
  }
  clearSettingsCache()
  invalidateLocations()
  await ensureDefaultLocation()
  await vault.setCopyDirs((await getLocations()).map((l) => l.path))
  await sweepTmp()
  // Public key for the host's nightly system backup (deploy/host/photox-sysbackup). Not fatal: only that job needs it.
  await writeSystemPublicKey().catch((e) => console.warn(`[vault] could not write ${config.dataDir}/system-backup.pub: ${e?.message ?? e}`))
  allowPlaintext(!marker.filesEncrypted)
  if (!handlersRegistered) { registerHandlers(); handlersRegistered = true }
  // Up to v0.6 every uploaded video was converted in the background. Videos are now converted only while
  // someone watches, so leftover jobs of that kind are simply dropped.
  await db.delete(schema.jobs).where(and(eq(schema.jobs.type, 'video.transcode'), inArray(schema.jobs.status, ['queued', 'running', 'failed'])))
  await startWorkers()
  startScheduler()
  if (!marker.filesEncrypted && !(await hasActiveJob('vault.migrate'))) await enqueue('vault.migrate', {}, { priority: 5, maxAttempts: 5 })
  // One-off for libraries uploaded before Live Photos were understood (jobs/livephotos.ts).
  // While the EXIF repair below is still due, it pairs Live Photos itself once it has read the identifiers.
  if (marker.imageMetaRefreshed && !marker.livePhotosPaired && !(await hasActiveJob('livephotos.backfill'))) await enqueue('livephotos.backfill', {}, { priority: -1, maxAttempts: 2 })
  // Up to v0.7.0, iPhone photos from iOS 18 on were stored without EXIF (jobs/imagemeta.ts). Read them again;
  // that job pairs Live Photos afterwards.
  if (!marker.imageMetaRefreshed && !(await hasActiveJob('images.meta'))) await enqueue('images.meta', {}, { priority: 0, maxAttempts: 2 })
  // Grid preview clips (v0.9): videos that never had one get queued. Once done this finds nothing.
  // Clip jobs from fresh uploads may be queued too; the backfill only adds the ones still missing.
  if (ffmpegPath() && !(await hasActiveJob('clips.backfill')) && (await videosWithoutClip(1)).length) {
    await enqueue('clips.backfill', {}, { priority: -3, maxAttempts: 2 })
  }
}

export async function onVaultLocked() {
  stopWorkers()
  // Decrypted search vectors and loaded models go with the key.
  invalidateSmartIndex()
  await releaseSmartEngine()
  await stopAllStreams()
  revokeAll()
  clearSettingsCache()
  await sweepTmp()
}

export function wireVault() {
  vault.onUnlocked(onVaultUnlocked)
  vault.onLocked(onVaultLocked)
  setViolationHandler((what, rowId) => {
    console.error(`[integrity] ${what} ${rowId} has a bad seal: the database was changed outside PhotoX. Ignoring that row.`)
    db.insert(schema.auditLog).values({ action: 'integrity.violation', targetType: what, targetId: rowId, details: { what } }).catch(() => {})
  })
}
