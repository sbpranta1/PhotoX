/**
 * Grouping face descriptors into people. Pure maths over L2-normalised 128-number SFace vectors, so
 * cosine similarity is just a dot product.
 *
 * SFace's published "same person" threshold is 0.363. That is tuned for a verification benchmark where
 * a wrong answer costs nothing; in a family library a wrong merge is the one mistake people really
 * notice, so auto-assign needs a much clearer match, and starting a brand-new person from scratch is
 * stricter still.
 */

/** A new face joins an existing person only this close to them. */
export const AUTO_ASSIGN = 0.52
/** Two unassigned faces are treated as neighbours at this distance when forming a new person. */
export const CLUSTER_LINK = 0.46
/** How many faces have to agree before an unnamed person is created (keeps one-off strangers out). */
export const CLUSTER_MIN = 3
/** The published SFace match threshold, kept for reference and used by "find more like this". */
export const SFACE_MATCH = 0.363

export type Vector = Float32Array | number[]

export function cosine(a: Vector, b: Vector): number {
  let d = 0
  for (let i = 0; i < a.length; i++) d += a[i]! * b[i]!
  return d
}

export function l2normalise(v: Vector): Float32Array {
  let n = 0
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!
  n = Math.sqrt(n)
  const out = new Float32Array(v.length)
  if (n < 1e-12) return out
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / n
  return out
}

/** Mean of a person's descriptors, re-normalised: a decent stand-in for "what they look like". */
export function centroid(vectors: Vector[]): Float32Array {
  const dim = vectors[0]?.length ?? 0
  const sum = new Float32Array(dim)
  for (const v of vectors) for (let i = 0; i < dim; i++) sum[i]! += v[i]!
  return l2normalise(sum)
}

/**
 * How well a face matches a person: the centroid says "is this their average look", the best single
 * face says "have we seen them like this before". Taking the lower of the two is what stops one odd
 * profile shot from pulling a stranger in, so both have to agree.
 */
export function personSimilarity(face: Vector, person: { centroid: Vector; faces: Vector[] }): number {
  if (!person.faces.length) return cosine(face, person.centroid)
  let best = -1
  for (const f of person.faces) best = Math.max(best, cosine(face, f))
  return Math.min(cosine(face, person.centroid), best)
}

export type Candidate<T> = { id: T; centroid: Vector; faces: Vector[] }

/** The person a face should join, or null when nothing is a clear enough match. */
export function bestMatch<T>(face: Vector, people: Candidate<T>[], threshold = AUTO_ASSIGN): { id: T; score: number } | null {
  let best: { id: T; score: number } | null = null
  for (const p of people) {
    const score = personSimilarity(face, p)
    if (score >= threshold && (!best || score > best.score)) best = { id: p.id, score }
  }
  return best
}

/**
 * Group unassigned faces into new people: a DBSCAN-style pass where a face with at least CLUSTER_MIN-1
 * close neighbours is a core point and pulls its neighbourhood in. Faces with nobody near them are left
 * alone rather than forced into a group, so "unassigned" really means "not sure yet".
 *
 * Returns index groups into `vectors`, biggest first.
 */
export function clusterFaces(vectors: Vector[], link = CLUSTER_LINK, minFaces = CLUSTER_MIN): number[][] {
  const n = vectors.length
  const neighbours: number[][] = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (cosine(vectors[i]!, vectors[j]!) >= link) { neighbours[i]!.push(j); neighbours[j]!.push(i) }
    }
  }
  const label = new Int32Array(n).fill(-1)
  const groups: number[][] = []
  for (let i = 0; i < n; i++) {
    if (label[i] !== -1 || neighbours[i]!.length < minFaces - 1) continue
    const id = groups.length
    const group: number[] = []
    const queue = [i]
    label[i] = id
    while (queue.length) {
      const k = queue.pop()!
      group.push(k)
      // Only core points spread the group further, so a chain of loose look-alikes can't merge two people.
      if (neighbours[k]!.length < minFaces - 1) continue
      for (const m of neighbours[k]!) if (label[m] === -1) { label[m] = id; queue.push(m) }
    }
    groups.push(group)
  }
  return groups.filter((g) => g.length >= minFaces).sort((a, b) => b.length - a.length).map((g) => g.sort((x, y) => x - y))
}
