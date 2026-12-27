// Look-alike photo grouping over 64-bit difference hashes (see dHash in process.ts).

/** Hamming distance between two 64-bit hashes held as [hi, lo] 32-bit halves. */
export function popcnt32(x: number) { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24 }
export const hamming = (h1: number, l1: number, h2: number, l2: number) => popcnt32((h1 ^ h2) >>> 0) + popcnt32((l1 ^ l2) >>> 0)

/**
 * Group hashes within `threshold` bits of each other. Pigeonhole trick: split the 64 bits into threshold+1
 * chunks; two hashes that close must agree exactly on at least one chunk, so we only compare within buckets.
 */
export function groupSimilar(hashes: string[], threshold: number): number[][] {
  const n = hashes.length
  const hi = new Uint32Array(n), lo = new Uint32Array(n)
  hashes.forEach((h, i) => { hi[i] = parseInt(h.slice(0, 8), 16) >>> 0; lo[i] = parseInt(h.slice(8, 16), 16) >>> 0 })
  const parent = Int32Array.from({ length: n }, (_, i) => i)
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  const k = Math.min(64, threshold + 1)
  const big = hashes.map((h) => BigInt('0x' + h))
  for (let chunk = 0; chunk < k; chunk++) {
    const from = Math.floor((chunk * 64) / k), to = Math.floor(((chunk + 1) * 64) / k)
    const mask = (1n << BigInt(to - from)) - 1n
    const buckets = new Map<bigint, number[]>()
    for (let i = 0; i < n; i++) {
      const key = (big[i] >> BigInt(from)) & mask
      const b = buckets.get(key)
      if (b) b.push(i); else buckets.set(key, [i])
    }
    for (const b of buckets.values()) {
      if (b.length < 2) continue
      for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) {
        const i = b[x], j = b[y]
        if (find(i) === find(j)) continue
        if (hamming(hi[i], lo[i], hi[j], lo[j]) <= threshold) parent[find(i)] = find(j)
      }
    }
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]) }
  return [...groups.values()].filter((g) => g.length > 1)
}
