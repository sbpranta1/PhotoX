/**
 * Face alignment: turn the five landmarks YuNet reports into a 112x112 crop in the pose SFace was
 * trained on. Pure maths, no model and no I/O, so it is unit-testable on its own.
 */

/**
 * The ArcFace/SFace 112x112 reference face, in the same order YuNet gives its landmarks:
 * right eye, left eye, nose tip, right mouth corner, left mouth corner (right/left as seen by the
 * camera). Same numbers OpenCV's FaceRecognizerSF::alignCrop uses.
 */
export const FACE_TEMPLATE: readonly (readonly [number, number])[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
]
export const ALIGNED_SIZE = 112

/** A 2x3 affine matrix as [a, b, tx, c, d, ty]: x' = a*x + b*y + tx, y' = c*x + d*y + ty. */
export type Affine = [number, number, number, number, number, number]

/**
 * Least-squares similarity transform (uniform scale + rotation + translation, no shear) taking the
 * detected landmarks to the reference face. This is Umeyama's solution for the 2-D case, which for a
 * rotation written as the complex number A + iB has the closed form below.
 */
export function similarityTransform(src: readonly (readonly [number, number])[], dst: readonly (readonly [number, number])[]): Affine {
  const n = src.length
  if (n < 2 || dst.length !== n) throw new Error('similarityTransform needs at least two matching points')
  let sx = 0, sy = 0, dx = 0, dy = 0
  for (let i = 0; i < n; i++) { sx += src[i]![0]; sy += src[i]![1]; dx += dst[i]![0]; dy += dst[i]![1] }
  sx /= n; sy /= n; dx /= n; dy /= n
  let varSrc = 0, a = 0, b = 0
  for (let i = 0; i < n; i++) {
    const px = src[i]![0] - sx, py = src[i]![1] - sy
    const qx = dst[i]![0] - dx, qy = dst[i]![1] - dy
    varSrc += px * px + py * py
    a += px * qx + py * qy
    b += px * qy - py * qx
  }
  // All source points on top of each other: nothing to rotate or scale by.
  if (varSrc < 1e-12) return [1, 0, dx - sx, 0, 1, dy - sy]
  const A = a / varSrc, B = b / varSrc
  return [A, -B, dx - (A * sx - B * sy), B, A, dy - (B * sx + A * sy)]
}

export function invertAffine(m: Affine): Affine {
  const det = m[0] * m[4] - m[1] * m[3]
  if (Math.abs(det) < 1e-12) throw new Error('Affine transform is not invertible')
  const i0 = m[4] / det, i1 = -m[1] / det, i3 = -m[3] / det, i4 = m[0] / det
  return [i0, i1, -(i0 * m[2] + i1 * m[5]), i3, i4, -(i3 * m[2] + i4 * m[5])]
}

export const applyAffine = (m: Affine, x: number, y: number): [number, number] => [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]]

export type RgbImage = { data: Uint8Array | Buffer; width: number; height: number }

/**
 * Inverse warp with bilinear sampling: for every output pixel, read where it came from in the source.
 * Edge pixels are clamped (a face at the border is padded with its own edge rather than black, which
 * the descriptor copes with better). 112x112x3 samples, so the cost is nothing next to the model run.
 */
export function warpAffine(src: RgbImage, m: Affine, size = ALIGNED_SIZE): Uint8Array {
  const inv = invertAffine(m)
  const { data, width: w, height: h } = src
  const out = new Uint8Array(size * size * 3)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [fx0, fy0] = applyAffine(inv, x + 0.5, y + 0.5)
      const x0 = Math.floor(fx0 - 0.5), y0 = Math.floor(fy0 - 0.5)
      const fx = fx0 - 0.5 - x0, fy = fy0 - 0.5 - y0
      const xa = Math.min(w - 1, Math.max(0, x0)), xb = Math.min(w - 1, Math.max(0, x0 + 1))
      const ya = Math.min(h - 1, Math.max(0, y0)), yb = Math.min(h - 1, Math.max(0, y0 + 1))
      const i00 = (ya * w + xa) * 3, i10 = (ya * w + xb) * 3, i01 = (yb * w + xa) * 3, i11 = (yb * w + xb) * 3
      const o = (y * size + x) * 3
      for (let ch = 0; ch < 3; ch++) {
        const top = data[i00 + ch]! * (1 - fx) + data[i10 + ch]! * fx
        const bot = data[i01 + ch]! * (1 - fx) + data[i11 + ch]! * fx
        out[o + ch] = Math.round(Math.min(255, Math.max(0, top * (1 - fy) + bot * fy)))
      }
    }
  }
  return out
}

/** The 2x3 matrix that puts a face with these landmarks into the 112x112 reference pose. */
export const alignmentFor = (landmarks: readonly (readonly [number, number])[]): Affine =>
  similarityTransform(landmarks, FACE_TEMPLATE)

/** Interleaved RGB bytes to the planar BGR float tensor both OpenCV Zoo models expect (0..255, no mean/scale). */
export function toBgrPlanar(rgb: Uint8Array, width: number, height: number): Float32Array {
  const n = width * height
  const out = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) {
    out[i] = rgb[i * 3 + 2]!
    out[n + i] = rgb[i * 3 + 1]!
    out[2 * n + i] = rgb[i * 3]!
  }
  return out
}
