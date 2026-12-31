/**
 * The vault holds the one master key that every photo, video, thumbnail and secret is encrypted with.
 *
 * The master key is random and never stored in the clear. vault.json only holds copies of it "wrapped"
 * (AES-256-GCM) by keys derived from the passphrase (scrypt) or the recovery key. After a restart the
 * server is sealed: it serves nothing but the unlock page until someone types the passphrase.
 * Losing the passphrase AND the recovery key means the library can never be decrypted again.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { config } from '../config'

export type VaultState = 'uninitialized' | 'sealed' | 'unlocked'
export type SlotKind = 'passphrase' | 'recovery'
type Kdf = { name: 'scrypt'; N: number; r: number; p: number; salt: string } | { name: 'hkdf'; salt: string }
export type KeySlot = { id: string; kind: SlotKind; label: string; createdAt: string; kdf: Kdf; iv: string; tag: string; wrapped: string }
type VaultFile = { format: 'photox-vault'; version: 1; id: string; createdAt: string; slots: KeySlot[] }

export const VAULT_FILE = join(config.dataDir, 'vault.json')
/** A copy of vault.json is kept next to the photos (it is useless without the passphrase). */
export const VAULT_COPY_NAME = '.photox-vault.json'
export const MIN_PASSPHRASE = 12
/** ~200 ms and 128 MiB per attempt on a desktop CPU: slows down guessing a lot. */
export const SCRYPT = { N: 2 ** 17, r: 8, p: 1 }
const SUBKEYS = ['files', 'integrity', 'secrets', 'tokens', 'tickets', 'disk', 'system', 'faces', 'smart'] as const
export type Subkey = (typeof SUBKEYS)[number]

export class VaultSealedError extends Error {
  constructor() { super('The vault is locked') }
}

let file: VaultFile | null = null
let master: Buffer | null = null
const keys = new Map<Subkey, Buffer>()
/** firstTime is true only right after setup() created the vault (one-off migration of an older library). */
export type UnlockInfo = { firstTime: boolean }
const unlockHooks: ((info: UnlockInfo) => Promise<void> | void)[] = []
const lockHooks: (() => Promise<void> | void)[] = []

const b64 = (b: Buffer) => b.toString('base64')
const unb64 = (s: string) => Buffer.from(s, 'base64')

function scrypt(pass: string, salt: Buffer, p: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCb(pass.normalize('NFKC'), salt, 32, { ...p, maxmem: 256 * 1024 * 1024 }, (e, k) => e ? reject(e) : resolve(k)))
}

// ---------- Recovery key: 32 random bytes as 13 groups of base32 ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function toBase32(buf: Buffer): string {
  let bits = 0, value = 0, out = ''
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5 }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}
function fromBase32(s: string): Buffer | null {
  let bits = 0, value = 0
  const out: number[] = []
  for (const ch of s) {
    const i = B32.indexOf(ch)
    if (i < 0) return null
    value = (value << 5) | i; bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8 }
  }
  return Buffer.from(out)
}
export const formatRecoveryKey = (raw: Buffer) => toBase32(raw).match(/.{1,4}/g)!.join('-')
/** Accepts the key with or without dashes/spaces, any case; 0/1/8 typed for O/I/B are forgiven. */
export function parseRecoveryKey(input: string): Buffer | null {
  const clean = input.toUpperCase().replace(/[\s-]/g, '').replace(/0/g, 'O').replace(/1/g, 'I').replace(/8/g, 'B')
  if (clean.length !== 52) return null
  const raw = fromBase32(clean)
  return raw && raw.length === 32 ? raw : null
}
export const looksLikeRecoveryKey = (s: string) => parseRecoveryKey(s) !== null

// ---------- Key slots ----------
const slotAad = (vaultId: string, s: Pick<KeySlot, 'id' | 'kind'>) => Buffer.from(`photox-vault|${vaultId}|${s.id}|${s.kind}`)

async function slotKek(slot: Pick<KeySlot, 'kdf'>, secret: string | Buffer): Promise<Buffer> {
  const salt = unb64(slot.kdf.salt)
  if (slot.kdf.name === 'scrypt') return scrypt(String(secret), salt, slot.kdf)
  return Buffer.from(hkdfSync('sha256', secret as Buffer, salt, 'photox-recovery-kek', 32))
}

async function makeSlot(vaultId: string, kind: SlotKind, label: string, secret: string | Buffer, mk: Buffer): Promise<KeySlot> {
  const kdf: Kdf = kind === 'passphrase' ? { name: 'scrypt', ...SCRYPT, salt: b64(randomBytes(16)) } : { name: 'hkdf', salt: b64(randomBytes(16)) }
  const base = { id: randomUUID(), kind, label, createdAt: new Date().toISOString(), kdf }
  const kek = await slotKek(base, secret)
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', kek, iv)
  c.setAAD(slotAad(vaultId, base))
  const wrapped = Buffer.concat([c.update(mk), c.final()])
  kek.fill(0)
  return { ...base, iv: b64(iv), tag: b64(c.getAuthTag()), wrapped: b64(wrapped) }
}

async function openSlot(vaultId: string, slot: KeySlot, secret: string | Buffer): Promise<Buffer | null> {
  const kek = await slotKek(slot, secret)
  try {
    const d = createDecipheriv('aes-256-gcm', kek, unb64(slot.iv))
    d.setAAD(slotAad(vaultId, slot))
    d.setAuthTag(unb64(slot.tag))
    return Buffer.concat([d.update(unb64(slot.wrapped)), d.final()])
  } catch {
    return null
  } finally {
    kek.fill(0)
  }
}

// ---------- File on disk ----------
async function save(v: VaultFile) {
  await mkdir(dirname(VAULT_FILE), { recursive: true })
  const tmp = `${VAULT_FILE}.${randomUUID()}.tmp`
  await writeFile(tmp, JSON.stringify(v, null, 2) + '\n', { mode: 0o600 })
  await rename(tmp, VAULT_FILE)
  await chmod(VAULT_FILE, 0o600).catch(() => {})
  file = v
  for (const dir of copyDirs) await writeCopy(dir)
}

let copyDirs: string[] = []
async function writeCopy(dir: string) {
  try {
    if (!existsSync(dir)) return
    const dst = join(dir, VAULT_COPY_NAME)
    await copyFile(VAULT_FILE, `${dst}.tmp`)
    await rename(`${dst}.tmp`, dst)
  } catch (e: any) {
    console.warn(`[vault] could not write a backup copy to ${dir}: ${e?.message ?? e}`)
  }
}
/** Keep a copy of vault.json in each storage location so a backup of the photos includes it. */
export async function setCopyDirs(dirs: string[]) {
  copyDirs = [...new Set(dirs)]
  if (file) for (const d of copyDirs) await writeCopy(d)
}

function parseVault(text: string): VaultFile {
  const v = JSON.parse(text)
  if (v?.format !== 'photox-vault' || v.version !== 1 || !Array.isArray(v.slots) || typeof v.id !== 'string') throw new Error('Not a PhotoX vault file')
  return v
}

/** Read vault.json. If it is missing, restore it from a copy next to the photos when one exists. */
export async function loadVault(copyCandidates: string[] = []): Promise<VaultState> {
  if (existsSync(VAULT_FILE)) {
    file = parseVault(await readFile(VAULT_FILE, 'utf8'))
  } else {
    for (const dir of copyCandidates) {
      const p = join(dir, VAULT_COPY_NAME)
      if (!existsSync(p)) continue
      file = parseVault(await readFile(p, 'utf8'))
      await mkdir(dirname(VAULT_FILE), { recursive: true })
      await copyFile(p, VAULT_FILE)
      console.warn(`[vault] vault.json was missing: restored it from ${p}`)
      break
    }
  }
  return state()
}

export const state = (): VaultState => master ? 'unlocked' : file ? 'sealed' : 'uninitialized'
export const isUnlocked = () => master !== null
export const vaultId = () => file?.id ?? null
export const slots = () => (file?.slots ?? []).map(({ id, kind, label, createdAt }) => ({ id, kind, label, createdAt }))

export function subkey(name: Subkey): Buffer {
  const k = keys.get(name)
  if (!k) throw new VaultSealedError()
  return k
}

function deriveKeys(mk: Buffer, id: string) {
  master = mk
  for (const name of SUBKEYS) keys.set(name, Buffer.from(hkdfSync('sha256', mk, Buffer.from(id), `photox:${name}`, 32)))
}

export const onUnlocked = (fn: (info: UnlockInfo) => Promise<void> | void) => { unlockHooks.push(fn) }
export const onLocked = (fn: () => Promise<void> | void) => { lockHooks.push(fn) }

async function runUnlockHooks(info: UnlockInfo) {
  for (const fn of unlockHooks) await fn(info)
}

// One key derivation at a time: each one uses 128 MiB of memory.
let busy: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = busy.then(fn, fn)
  busy = run.catch(() => {})
  return run
}

// ---------- Brute-force brake ----------
let failures = 0
let blockedUntil = 0
export function unlockRetryAfter(): number {
  return Math.max(0, Math.ceil((blockedUntil - Date.now()) / 1000))
}
function noteFailure() {
  failures++
  // 3 free tries, then 2 s, 4 s, 8 s ... up to 10 minutes between attempts.
  if (failures >= 3) blockedUntil = Date.now() + Math.min(600, 2 ** (failures - 2)) * 1000
}
export const resetBrake = () => { failures = 0; blockedUntil = 0 }

export type SetupResult = { recoveryKey: string }

export function setup(passphrase: string, label = 'Main passphrase'): Promise<SetupResult> {
  return serial(async () => {
    if (file) throw new Error('The vault is already set up')
    if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE} characters`)
    const id = randomUUID()
    const mk = randomBytes(32)
    const recovery = randomBytes(32)
    const v: VaultFile = { format: 'photox-vault', version: 1, id, createdAt: new Date().toISOString(), slots: [] }
    v.slots.push(await makeSlot(id, 'passphrase', label, passphrase, mk))
    v.slots.push(await makeSlot(id, 'recovery', 'Recovery key', recovery, mk))
    // The key is saved before anything is encrypted with it, so it can never be lost half way.
    await save(v)
    deriveKeys(mk, id)
    const recoveryKey = formatRecoveryKey(recovery)
    recovery.fill(0)
    try {
      await runUnlockHooks({ firstTime: true })
    } catch (e) {
      // The vault exists; the server goes back to sealed and the next unlock finishes the start-up.
      wipe()
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { recoveryKey })
    }
    return { recoveryKey }
  })
}

/** Try the secret against every slot. A recovery key is recognised by its shape. */
async function findMaster(secret: string): Promise<{ mk: Buffer; slot: KeySlot } | null> {
  if (!file) return null
  const rk = parseRecoveryKey(secret)
  // Recovery slots are cheap to try, so they go first when the input has the right shape.
  const order = [...file.slots.filter((s) => s.kind === 'recovery' && rk), ...file.slots.filter((s) => s.kind === 'passphrase')]
  for (const slot of order) {
    const mk = await openSlot(file.id, slot, slot.kind === 'recovery' ? rk! : secret)
    if (mk) return { mk, slot }
  }
  return null
}

export type UnlockResult = { ok: true; slot: { id: string; kind: SlotKind; label: string } } | { ok: false; retryAfter: number }

export function unlock(secret: string): Promise<UnlockResult> {
  return serial(async () => {
    if (!file) throw new Error('The vault is not set up yet')
    if (master) return { ok: true, slot: { id: '', kind: 'passphrase', label: 'already unlocked' } } as UnlockResult
    const wait = unlockRetryAfter()
    if (wait > 0) return { ok: false, retryAfter: wait }
    const found = await findMaster(secret)
    if (!found) { noteFailure(); return { ok: false, retryAfter: unlockRetryAfter() } }
    resetBrake()
    deriveKeys(found.mk, file.id)
    try {
      await runUnlockHooks({ firstTime: false })
    } catch (e) {
      wipe()
      throw e
    }
    return { ok: true, slot: { id: found.slot.id, kind: found.slot.kind, label: found.slot.label } }
  })
}

function wipe() {
  master?.fill(0)
  master = null
  for (const k of keys.values()) k.fill(0)
  keys.clear()
}

/** Forget the keys. Everything stops being readable until the next unlock. */
export async function lock() {
  if (!master) return
  for (const fn of lockHooks) await Promise.resolve(fn()).catch((e) => console.error('[vault] lock hook', e))
  wipe()
}

/** Check a secret without changing anything (used to confirm vault changes). */
export function verifySecret(secret: string): Promise<boolean> {
  return serial(async () => {
    const wait = unlockRetryAfter()
    if (wait > 0) return false
    const found = await findMaster(secret)
    if (!found) { noteFailure(); return false }
    const same = !!master && timingSafeEqual(found.mk, master)
    found.mk.fill(0)
    if (same) resetBrake()
    return same
  })
}

function requireOpen(): { v: VaultFile; mk: Buffer } {
  if (!file || !master) throw new VaultSealedError()
  return { v: file, mk: master }
}

export function addPassphrase(passphrase: string, label: string) {
  return serial(async () => {
    const { v, mk } = requireOpen()
    if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE} characters`)
    const slot = await makeSlot(v.id, 'passphrase', label || 'Passphrase', passphrase, mk)
    await save({ ...v, slots: [...v.slots, slot] })
    return { id: slot.id, kind: slot.kind, label: slot.label, createdAt: slot.createdAt }
  })
}

export function removeSlot(id: string) {
  return serial(async () => {
    const { v } = requireOpen()
    const slot = v.slots.find((s) => s.id === id)
    if (!slot) throw new Error('No such key')
    const rest = v.slots.filter((s) => s.id !== id)
    if (!rest.some((s) => s.kind === 'passphrase')) throw new Error('The last passphrase cannot be removed')
    await save({ ...v, slots: rest })
  })
}

export function changePassphrase(id: string, passphrase: string) {
  return serial(async () => {
    const { v, mk } = requireOpen()
    const old = v.slots.find((s) => s.id === id && s.kind === 'passphrase')
    if (!old) throw new Error('No such passphrase')
    if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE} characters`)
    const slot = await makeSlot(v.id, 'passphrase', old.label, passphrase, mk)
    await save({ ...v, slots: v.slots.map((s) => (s.id === id ? slot : s)) })
  })
}

/** Replace the recovery key. The old one stops working immediately. */
export function regenerateRecovery(): Promise<SetupResult> {
  return serial(async () => {
    const { v, mk } = requireOpen()
    const recovery = randomBytes(32)
    const slot = await makeSlot(v.id, 'recovery', 'Recovery key', recovery, mk)
    await save({ ...v, slots: [...v.slots.filter((s) => s.kind !== 'recovery'), slot] })
    const recoveryKey = formatRecoveryKey(recovery)
    recovery.fill(0)
    return { recoveryKey }
  })
}

// ---------- One-time setup code ----------
// A brand-new server prints this to its console. Setting up the vault needs it, so someone who finds the
// site before you do (for example through the tunnel) cannot claim it.
let setupCode: string | null = null
export function setupCodeFor(): string {
  if (!setupCode) {
    const preset = process.env.PHOTOX_SETUP_CODE?.trim()
    setupCode = preset && preset.length >= 8 ? preset : toBase32(randomBytes(10)).match(/.{4}/g)!.join('-')
  }
  return setupCode
}
export function checkSetupCode(given: string): boolean {
  const a = Buffer.from(setupCodeFor().toUpperCase().replace(/[\s-]/g, ''))
  const b = Buffer.from(String(given).toUpperCase().replace(/[\s-]/g, ''))
  return a.length === b.length && timingSafeEqual(a, b)
}
