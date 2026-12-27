import { constants } from 'node:fs'
import { access, mkdir, readFile, statfs, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { eq } from 'drizzle-orm'
import { config } from '../config'
import { db, schema } from '../db'
import type { StorageLocation } from '../db/schema'

let cache: StorageLocation[] | null = null

export async function getLocations(): Promise<StorageLocation[]> {
  if (!cache) cache = await db.select().from(schema.storageLocations).orderBy(schema.storageLocations.createdAt)
  return cache
}
export const invalidateLocations = () => { cache = null }

export async function getLocation(id: string): Promise<StorageLocation> {
  const loc = (await getLocations()).find((l) => l.id === id)
  if (!loc) throw new Error(`Storage location ${id} not found`)
  return loc
}

export async function getDefaultLocation(): Promise<StorageLocation> {
  const locs = await getLocations()
  const loc = locs.find((l) => l.isDefault) ?? locs[0]
  if (!loc) throw new Error('No storage location configured')
  return loc
}

/** Absolute path of a library-relative path (always stored with forward slashes). */
export const absPath = (loc: StorageLocation, rel: string) => join(loc.path, ...rel.split('/'))

export function normalizeLocationPath(p: string): string {
  const n = normalize(resolve(p))
  return n.length > 1 && n.endsWith(sep) ? n.slice(0, -1) : n
}

export function isInside(child: string, parent: string) {
  const c = normalizeLocationPath(child) + sep, p = normalizeLocationPath(parent) + sep
  return c.startsWith(p) || p.startsWith(c)
}

export async function ensureDefaultLocation() {
  const locs = await getLocations()
  if (locs.length) return
  const path = normalizeLocationPath(config.defaultLibraryPath)
  await mkdir(path, { recursive: true })
  await db.insert(schema.storageLocations).values({ name: 'Primary library', path, isDefault: true })
  invalidateLocations()
  console.log(`[storage] created default library at ${path}`)
}

export async function setDefaultLocation(id: string) {
  await db.transaction(async (tx) => {
    await tx.update(schema.storageLocations).set({ isDefault: false })
    await tx.update(schema.storageLocations).set({ isDefault: true }).where(eq(schema.storageLocations.id, id))
  })
  invalidateLocations()
}

export async function diskUsage(path: string) {
  try {
    const s = await statfs(path)
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize
    return { totalBytes: total, freeBytes: free, usedBytes: total - s.bfree * s.bsize }
  } catch {
    return null
  }
}

export async function checkWritable(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK)
    const probe = join(path, `.photox-write-test-${process.pid}`)
    await writeFile(probe, 'ok')
    await unlink(probe)
    return true
  } catch {
    return false
  }
}

export function validateNewLocationPath(p: string) {
  if (!isAbsolute(p)) return 'Path must be absolute'
  if (/^\/(proc|sys|dev|etc|bin|sbin|usr|boot|lib|lib64)(\/|$)/.test(p)) return 'System directories are not allowed'
  return null
}

export type RaidArray = {
  name: string; state: string; level: string | null; devices: { name: string; role: number; failed: boolean }[]
  totalDevices: number | null; activeDevices: number | null; map: string | null; healthy: boolean
  operation: { kind: string; percent: number; finish: string | null } | null
}

/** Linux software RAID (mdadm) status from /proc/mdstat. Works inside containers. */
export async function raidStatus(): Promise<{ available: boolean; arrays: RaidArray[] }> {
  let text: string
  try { text = await readFile('/proc/mdstat', 'utf8') } catch { return { available: false, arrays: [] } }
  const arrays: RaidArray[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(md\S+)\s*:\s*(\S+)\s+(?:\((?:auto-)?read-only\)\s+)?(raid\d+|linear)?\s*(.*)$/)
    if (!m) continue
    const devices = m[4].trim().split(/\s+/).filter(Boolean).map((d) => {
      const dm = d.match(/^(\S+?)\[(\d+)\](\(\w\))?$/)
      return { name: dm?.[1] ?? d, role: Number(dm?.[2] ?? -1), failed: dm?.[3] === '(F)' }
    })
    const arr: RaidArray = { name: m[1], state: m[2], level: m[3] ?? null, devices, totalDevices: null, activeDevices: null, map: null, healthy: true, operation: null }
    for (let j = i + 1; j < lines.length && lines[j].startsWith(' '); j++) {
      const st = lines[j].match(/\[(\d+)\/(\d+)\]\s+\[([U_]+)\]/)
      if (st) { arr.totalDevices = +st[1]; arr.activeDevices = +st[2]; arr.map = st[3] }
      const op = lines[j].match(/(recovery|resync|reshape|check)\s*=\s*([\d.]+)%.*?(?:finish=(\S+))?/)
      if (op) arr.operation = { kind: op[1], percent: +op[2], finish: op[3] ?? null }
    }
    arr.healthy = arr.state === 'active' && !devices.some((d) => d.failed) && (arr.map === null || !arr.map.includes('_'))
    arrays.push(arr)
  }
  return { available: true, arrays }
}

const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'ntfs', 'ntfs3', 'fuseblk', 'exfat', 'vfat', 'f2fs', 'nfs', 'nfs4', 'cifs', 'smb3'])

/** Mounted filesystems that could hold a library (from /proc/mounts). */
export async function listMounts() {
  let text: string
  try { text = await readFile('/proc/mounts', 'utf8') } catch { return [] }
  const seen = new Set<string>()
  const out: { device: string; mountPoint: string; fsType: string; readOnly: boolean; totalBytes: number; freeBytes: number }[] = []
  for (const line of text.split('\n')) {
    const [device, rawMp, fsType, opts] = line.split(' ')
    if (!device || !REAL_FS.has(fsType)) continue
    const mountPoint = rawMp.replace(/\\040/g, ' ')
    if (/^\/(proc|sys|dev|run|etc|boot)(\/|$)/.test(mountPoint) && !mountPoint.startsWith('/run/media')) continue
    if (seen.has(mountPoint)) continue
    seen.add(mountPoint)
    const u = await diskUsage(mountPoint)
    out.push({ device, mountPoint, fsType, readOnly: opts.split(',').includes('ro'), totalBytes: u?.totalBytes ?? 0, freeBytes: u?.freeBytes ?? 0 })
  }
  return out
}

/** Physical disks/partitions via lsblk (if installed). */
export async function blockDevices() {
  const lsblk = Bun.which('lsblk')
  if (!lsblk) return []
  try {
    const p = Bun.spawn([lsblk, '-J', '-b', '-o', 'NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT,MODEL,SERIAL,TRAN,ROTA,LABEL'], { stdout: 'pipe', stderr: 'ignore' })
    const json = JSON.parse(await new Response(p.stdout).text())
    return json.blockdevices ?? []
  } catch {
    return []
  }
}
