/** Tiny in-memory fixed-window limiter (single process is fine for a family server). */
const buckets = new Map<string, { count: number; resetAt: number }>()

export function hit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now()
  let b = buckets.get(key)
  if (!b || b.resetAt < now) {
    b = { count: 0, resetAt: now + windowMs }
    buckets.set(key, b)
  }
  b.count++
  return { ok: b.count <= limit, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) }
}

export const reset = (key: string) => buckets.delete(key)

setInterval(() => {
  const now = Date.now()
  for (const [k, b] of buckets) if (b.resetAt < now) buckets.delete(k)
}, 60_000).unref?.()
