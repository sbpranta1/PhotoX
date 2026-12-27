/**
 * Passkey (WebAuthn) helpers that need no database, so the unit tests can load them.
 *
 * The Relying Party ID is the bare domain a passkey is bound to: a credential made for
 * `photos.example.com` is unusable anywhere else, which is what stops a phishing site from
 * replaying it. It must therefore come from the address the family actually uses
 * (settings.server.externalUrl), not from whatever Host header a request carries.
 */

/** Hosts a passkey may be created on even without an external URL, so development works over http. */
const DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export const isLocalHost = (host: string) => DEV_HOSTS.has(host.toLowerCase())

export type RpConfig = { rpID: string; origins: string[] }

/**
 * Derives the RP ID and the origins a ceremony is accepted from.
 *
 * `externalUrl` wins when the admin set one. Without it the request's own origin is used, which is
 * only safe for a loopback address (development) because any other Host header is attacker-chosen.
 * Returns null when no usable origin exists, and the caller answers "configure the external URL".
 */
export function rpConfig(externalUrl: string, requestOrigin: string): RpConfig | null {
  const ext = parseOrigin(externalUrl)
  if (ext) {
    const req = parseOrigin(requestOrigin)
    // A tunnel or proxy in front may also serve the app on localhost during development.
    const origins = req && req.origin !== ext.origin && isLocalHost(req.host) ? [ext.origin, req.origin] : [ext.origin]
    return { rpID: ext.host, origins }
  }
  const req = parseOrigin(requestOrigin)
  if (!req || !isLocalHost(req.host)) return null
  return { rpID: req.host, origins: [req.origin] }
}

/** Host without the port (an RP ID is a domain, never host:port) and the full origin. */
function parseOrigin(value: string): { host: string; origin: string } | null {
  const v = value?.trim()
  if (!v) return null
  try {
    const u = new URL(v)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return { host: u.hostname, origin: u.origin }
  } catch {
    return null
  }
}

export type ChallengeKind = 'register' | 'login' | 'reauth'

type Entry = { kind: ChallengeKind; bind: string; userId: string | null; expiresAt: number }

/**
 * Challenges live on the server, expire quickly and work once. `bind` ties a challenge to the
 * browser that asked for it (the session for a signed-in ceremony, a cookie nonce for a sign-in),
 * so a challenge handed to one visitor cannot be completed by another.
 */
export class ChallengeStore {
  constructor(private ttlMs = 120_000) {}
  private entries = new Map<string, Entry>()

  put(challenge: string, kind: ChallengeKind, bind: string, userId: string | null = null, now = Date.now()) {
    this.sweep(now)
    this.entries.set(challenge, { kind, bind, userId, expiresAt: now + this.ttlMs })
  }

  /** Consumes a challenge: returns it only once, and only for the same kind and browser. */
  take(challenge: string, kind: ChallengeKind, bind: string, now = Date.now()): Entry | null {
    this.sweep(now)
    const e = this.entries.get(challenge)
    if (!e) return null
    this.entries.delete(challenge)
    if (e.kind !== kind || e.bind !== bind || e.expiresAt < now) return null
    return e
  }

  get size() {
    return this.entries.size
  }

  sweep(now = Date.now()) {
    for (const [k, e] of this.entries) if (e.expiresAt < now) this.entries.delete(k)
  }
}

/** A name for the passkey list when the browser gives no hint, from the client's user agent. */
export function passkeyDeviceName(ua: string | undefined, transports: string[] | undefined): string {
  if (transports?.includes('internal')) {
    if (/iPhone|iPad|Mac OS/.test(ua ?? '')) return 'iCloud Keychain'
    if (/Android/.test(ua ?? '')) return 'Android device'
    if (/Windows/.test(ua ?? '')) return 'Windows Hello'
  }
  if (transports?.includes('hybrid')) return 'Phone or tablet'
  if (transports?.includes('usb') || transports?.includes('nfc')) return 'Security key'
  return 'Passkey'
}
