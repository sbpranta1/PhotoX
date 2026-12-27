import { getSettings } from '../lib/settings'
import { lastBackupRun, lastScheduledSlot } from './backup'
import { enqueue, hasActiveJob } from './queue'
import { geoStatus, hasDataset, relabelDue } from '../media/geocode'
import { isUnlocked } from '../lib/vault'

let lastDaily = ''
let lastGeoAttempt = 0
let lastRelabelAttempt = 0

/**
 * Back-off for the once-off place-name jobs. Both are enqueued with one
 * attempt and clear themselves only on success, so without this a download
 * that cannot reach GeoNames, or a relabel pass that throws, would queue a new
 * job every tick forever.
 */
export const retryDue = (lastAttempt: number, now: number, everyMs = 3600_000) => now - lastAttempt > everyMs

async function tick() {
  // Sealed vault: settings and files can't be read, so nothing is scheduled until the next unlock.
  if (!isUnlocked()) return
  const now = new Date()
  const today = now.toDateString()
  // Daily housekeeping: once per day (and once at boot).
  if (lastDaily !== today) {
    lastDaily = today
    await enqueue('trash.purge', {}, { priority: -1 })
    await enqueue('maintenance', {}, { priority: -1 })
    await enqueue('uploads.cleanup', {}, { priority: -1 })
  }
  const { backup, geocoding } = await getSettings()
  // Place names: fetch the GeoNames file once (retried hourly if the server was offline).
  if (geocoding.enabled && !geoStatus.downloading && !(await hasDataset(geocoding.dataset)) && retryDue(lastGeoAttempt, now.getTime()) && !(await hasActiveJob('geodata.download'))) {
    lastGeoAttempt = now.getTime()
    await enqueue('geodata.download', { dataset: geocoding.dataset }, { priority: -1, maxAttempts: 1 })
  }
  // Place names the server would read differently today (new parsing rules): relabel every photo once.
  else if (geocoding.enabled && retryDue(lastRelabelAttempt, now.getTime()) && (await hasDataset(geocoding.dataset)) && (await relabelDue()) && !(await hasActiveJob('places.backfill'))) {
    lastRelabelAttempt = now.getTime()
    await enqueue('places.backfill', { all: true }, { priority: -2, maxAttempts: 1 })
  }
  if (backup.enabled && backup.repository && backup.password && !(await hasActiveJob('backup.run'))) {
    const slot = lastScheduledSlot(backup, now)
    const last = await lastBackupRun()
    const due = last ? last.startedAt < slot : now.getTime() - slot.getTime() < 3600_000
    if (due) await enqueue('backup.run', { trigger: 'schedule' }, { maxAttempts: 1 })
  }
}

let started = false
export function startScheduler() {
  if (started) return
  started = true
  const run = () => tick().catch((e) => console.error('[scheduler]', e))
  setTimeout(run, 5_000)
  setInterval(run, 60_000)
}
