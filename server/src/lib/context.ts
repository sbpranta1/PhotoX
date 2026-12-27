import type { Server } from 'bun'
import type { Context } from 'hono'
import type { User } from '../db/schema'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { config } from '../config'

export type AppEnv = {
  Bindings: { server?: Server<unknown> }
  Variables: {
    user: User | null
    sessionId: string | null
    authKind: 'session' | 'apikey' | null
    /** Locked folder is open for this session until this time. */
    lockedUntil: Date | null
  }
}
export type Ctx = Context<AppEnv>

function peerIp(c: Ctx): string | null {
  try {
    return c.env?.server?.requestIP(c.req.raw)?.address ?? null
  } catch {
    return null
  }
}

/** Loopback or private network: where cloudflared / a reverse proxy on the same machine or Docker network connects from. */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip
  if (/^127\./.test(v4) || /^10\./.test(v4) || /^192\.168\./.test(v4) || /^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return true
  const v6 = ip.toLowerCase()
  return v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd')
}

/**
 * Forwarded headers are only believed when they could not have been forged: TRUST_PROXY (every request
 * comes through a proxy), or TRUST_CLOUDFLARE and the connection comes from cloudflared on a private address.
 */
function proxied(c: Ctx): boolean {
  if (config.trustProxy) return true
  if (!config.trustCloudflare) return false
  const peer = peerIp(c)
  if (!peer) return false
  if (config.trustedProxies.length) return trustedPeers.has(normalizeIp(peer))
  return isPrivateIp(peer)
}

const normalizeIp = (ip: string) => (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip).toLowerCase()

/** Addresses of TRUSTED_PROXIES, re-resolved every 30 s (a container gets a new IP when it is recreated). */
let trustedPeers = new Set<string>()
const lastKnown = new Map<string, { ips: string[]; at: number }>()
const KEEP_LAST_MS = 2 * 60_000
export async function refreshTrustedProxies() {
  const next = new Set<string>()
  for (const name of config.trustedProxies) {
    if (isIP(name)) { next.add(normalizeIp(name)); continue }
    try {
      const ips = (await lookup(name, { all: true })).map((a) => normalizeIp(a.address))
      lastKnown.set(name, { ips, at: Date.now() })
      for (const ip of ips) next.add(ip)
    } catch {
      // Lookup failed (cloudflared restarting): keep this name's last addresses for a short while only,
      // since Docker may hand a stale address to another container later.
      const last = lastKnown.get(name)
      if (last && Date.now() - last.at < KEEP_LAST_MS) for (const ip of last.ips) next.add(ip)
    }
  }
  trustedPeers = next
}
if (config.trustCloudflare && config.trustedProxies.length) {
  void refreshTrustedProxies()
  setInterval(() => void refreshTrustedProxies(), 30_000).unref?.()
}

export function clientIp(c: Ctx): string | null {
  if (proxied(c)) {
    const cf = config.trustCloudflare ? c.req.header('cf-connecting-ip')?.trim() : undefined
    if (cf) return cf
    const xff = c.req.header('x-forwarded-for')
    if (xff) return xff.split(',')[0].trim()
  }
  return peerIp(c)
}

export function isHttps(c: Ctx): boolean {
  if (proxied(c) && c.req.header('x-forwarded-proto')) return c.req.header('x-forwarded-proto') === 'https'
  return new URL(c.req.url).protocol === 'https:'
}

/** Origin the browser used to reach us (respects reverse proxy headers). */
export function requestOrigin(c: Ctx): string {
  const u = new URL(c.req.url)
  const host = (proxied(c) && c.req.header('x-forwarded-host')) || c.req.header('host') || u.host
  return `${isHttps(c) ? 'https' : 'http'}://${host}`
}
