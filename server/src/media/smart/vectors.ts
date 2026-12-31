/**
 * Small, dependency-free vector maths for Smart search.
 *
 * Embeddings are L2-normalised 512-number CLIP vectors. They are kept as int8 with one scale each
 * (512 bytes instead of 2 KB): the cosine error that adds is far below anything that changes a result,
 * and the whole index of a 50,000 photo library fits in about 25 MB of memory.
 */

export const DIM = 512

export function l2normalise(v: Float32Array): Float32Array {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i]! * v[i]!
  const n = Math.sqrt(s) || 1
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / n
  return out
}

export type Quantised = { q: Int8Array; scale: number }

/** v[i] ~= q[i] * scale. */
export function quantise(v: Float32Array): Quantised {
  let max = 0
  for (let i = 0; i < v.length; i++) max = Math.max(max, Math.abs(v[i]!))
  const scale = max / 127 || 1
  const q = new Int8Array(v.length)
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(v[i]! / scale)))
  return { q, scale }
}

export function dequantise({ q, scale }: Quantised): Float32Array {
  const out = new Float32Array(q.length)
  for (let i = 0; i < q.length; i++) out[i] = q[i]! * scale
  return out
}

/** Pack as [float32 scale][int8 x DIM] for storage. */
export function pack({ q, scale }: Quantised): Buffer {
  const b = Buffer.alloc(4 + q.length)
  b.writeFloatLE(scale, 0)
  Buffer.from(q.buffer, q.byteOffset, q.byteLength).copy(b, 4)
  return b
}

export function unpack(b: Buffer): Quantised {
  const scale = b.readFloatLE(0)
  const q = new Int8Array(b.length - 4)
  for (let i = 0; i < q.length; i++) q[i] = b.readInt8(4 + i)
  return { q, scale }
}

/**
 * Every embedding of the library in one flat block, so scoring a search is one tight loop.
 * Row i is ids[i]; rows are appended or overwritten in place, never shuffled.
 */
export class VectorIndex {
  ids: string[] = []
  owners: string[] = []
  private rowOf = new Map<string, number>()
  private data = new Int8Array(0)
  private scales = new Float32Array(0)
  /** Bumped on every change, so cached duplicate pairs know when they are stale. */
  version = 0

  get size() { return this.ids.length }

  private grow(min: number) {
    if (this.scales.length >= min) return
    const cap = Math.max(min, this.scales.length * 2, 1024)
    const d = new Int8Array(cap * DIM); d.set(this.data); this.data = d
    const s = new Float32Array(cap); s.set(this.scales); this.scales = s
  }

  set(id: string, owner: string, v: Quantised) {
    let row = this.rowOf.get(id)
    if (row === undefined) {
      row = this.ids.length
      this.grow(row + 1)
      this.ids.push(id); this.owners.push(owner); this.rowOf.set(id, row)
    }
    this.data.set(v.q, row * DIM)
    this.scales[row] = v.scale
    this.version++
  }

  has(id: string) { return this.rowOf.has(id) }
  row(id: string) { return this.rowOf.get(id) }

  vector(row: number): Float32Array {
    const out = new Float32Array(DIM), s = this.scales[row]!, o = row * DIM
    for (let i = 0; i < DIM; i++) out[i] = this.data[o + i]! * s
    return out
  }

  /** Cosine of a float query against one row. */
  score(query: Float32Array, row: number): number {
    const o = row * DIM
    let s = 0
    for (let i = 0; i < DIM; i++) s += query[i]! * this.data[o + i]!
    return s * this.scales[row]!
  }

  /** Cosine between two rows. */
  pair(a: number, b: number): number {
    const oa = a * DIM, ob = b * DIM, d = this.data
    let s = 0
    for (let i = 0; i < DIM; i++) s += d[oa + i]! * d[ob + i]!
    return s * this.scales[a]! * this.scales[b]!
  }
}

/** Mulberry32: a seeded generator, so the hash planes (and so the results) are the same on every run. */
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r())

export type PairOpts = {
  /** Lowest cosine to report. */
  min: number
  /** Rows to compare against their neighbours in this order (time order catches bursts reliably). */
  order?: number[]
  /** How many following rows in `order` each row is compared with. */
  window?: number
  tables?: number
  bits?: number
}

/**
 * Pairs of rows whose cosine is at least `min`, without comparing everything with everything (50,000
 * photos would be over a billion comparisons). Two sources of candidates:
 *  - neighbours in time: shots taken a moment apart are compared directly;
 *  - random-hyperplane hashing: rows that land in the same bucket of any table are compared. The
 *    vectors are centred on the library mean first, because CLIP puts every photo in one narrow cone and
 *    raw hashes would put half the library in one bucket.
 * Copies far apart in time (a re-saved download, a WhatsApp forward) are found by the hashing, which at
 * the similarities that matter for copies (0.95+) finds practically all of them.
 */
export function similarPairs(ix: VectorIndex, rows: number[], opts: PairOpts): [number, number, number][] {
  const { min, window = 12, tables = 16, bits = 12 } = opts
  const out: [number, number, number][] = []
  const seen = new Set<number>()
  const n = ix.size
  const check = (a: number, b: number) => {
    if (a === b) return
    const lo = Math.min(a, b), hi = Math.max(a, b)
    const key = lo * n + hi
    if (seen.has(key)) return
    seen.add(key)
    const s = ix.pair(lo, hi)
    if (s >= min) out.push([lo, hi, s])
  }

  const order = opts.order ?? rows
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j <= i + window && j < order.length; j++) check(order[i]!, order[j]!)
  }

  if (rows.length > window + 1) {
    const mean = new Float32Array(DIM)
    for (const r of rows) { const v = ix.vector(r); for (let i = 0; i < DIM; i++) mean[i]! += v[i]! / rows.length }
    const centred = rows.map((r) => { const v = ix.vector(r); for (let i = 0; i < DIM; i++) v[i]! -= mean[i]!; return v })
    const rand = rng(0x5eed)
    for (let t = 0; t < tables; t++) {
      const planes = Array.from({ length: bits }, () => Float32Array.from({ length: DIM }, () => gauss(rand)))
      const buckets = new Map<number, number[]>()
      centred.forEach((v, k) => {
        let key = 0
        for (let b = 0; b < bits; b++) {
          const p = planes[b]!
          let s = 0
          for (let i = 0; i < DIM; i++) s += v[i]! * p[i]!
          if (s > 0) key |= 1 << b
        }
        const list = buckets.get(key)
        list ? list.push(k) : buckets.set(key, [k])
      })
      for (const list of buckets.values()) {
        // A huge bucket means near-identical vectors (or a degenerate library); cap the work it can cause.
        const m = Math.min(list.length, 400)
        for (let x = 0; x < m; x++) for (let y = x + 1; y < m; y++) check(rows[list[x]!]!, rows[list[y]!]!)
      }
    }
  }
  return out
}

/** Connected groups (2+ members) from pairs over rows 0..n-1. */
export function groupPairs(pairs: [number, number, number][]): number[][] {
  const parent = new Map<number, number>()
  const find = (x: number): number => {
    let r = x
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!
    let c = x
    while (c !== r) { const nx = parent.get(c)!; parent.set(c, r); c = nx }
    return r
  }
  for (const [a, b] of pairs) {
    if (!parent.has(a)) parent.set(a, a)
    if (!parent.has(b)) parent.set(b, b)
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }
  const groups = new Map<number, number[]>()
  for (const x of parent.keys()) {
    const r = find(x)
    const g = groups.get(r)
    g ? g.push(x) : groups.set(r, [x])
  }
  return [...groups.values()].filter((g) => g.length > 1).map((g) => g.sort((a, b) => a - b))
}
