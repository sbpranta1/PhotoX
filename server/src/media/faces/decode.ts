/**
 * Turning YuNet's twelve raw output tensors into face boxes. The ONNX graph stops at the anchor grids,
 * so the decoding OpenCV's FaceDetectorYN does in C++ happens here instead. Pure, so it is unit-tested
 * against hand-built tensors without a model file.
 */

/** YuNet predicts on three anchor grids, one per stride; a 640x640 input gives 80x80, 40x40 and 20x20 cells. */
export const STRIDES = [8, 16, 32] as const

export type RawOutputs = Record<string, { data: Float32Array | number[] }>

export type DetectedFace = {
  /** Pixels in the image that was fed to the detector. */
  x: number; y: number; width: number; height: number
  score: number
  /** Right eye, left eye, nose, right mouth corner, left mouth corner, in the same pixel space. */
  landmarks: [number, number][]
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

/**
 * Decode every anchor above `minScore`. The score is the geometric mean of the classification and
 * objectness heads (as in OpenCV); the box is a centre offset in cells plus a log-space size.
 */
export function decodeYunet(out: RawOutputs, inputWidth: number, inputHeight: number, minScore: number): DetectedFace[] {
  const faces: DetectedFace[] = []
  for (const stride of STRIDES) {
    const cls = out[`cls_${stride}`]?.data, obj = out[`obj_${stride}`]?.data
    const bbox = out[`bbox_${stride}`]?.data, kps = out[`kps_${stride}`]?.data
    if (!cls || !obj || !bbox || !kps) throw new Error(`YuNet output is missing the stride-${stride} tensors`)
    const cols = Math.floor(inputWidth / stride), rows = Math.floor(inputHeight / stride)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c
        const score = Math.sqrt(clamp01(cls[i]!) * clamp01(obj[i]!))
        if (score < minScore) continue
        const cx = (c + bbox[i * 4]!) * stride, cy = (r + bbox[i * 4 + 1]!) * stride
        const w = Math.exp(bbox[i * 4 + 2]!) * stride, h = Math.exp(bbox[i * 4 + 3]!) * stride
        const landmarks: [number, number][] = []
        for (let n = 0; n < 5; n++) landmarks.push([(c + kps[i * 10 + 2 * n]!) * stride, (r + kps[i * 10 + 2 * n + 1]!) * stride])
        faces.push({ x: cx - w / 2, y: cy - h / 2, width: w, height: h, score, landmarks })
      }
    }
  }
  return faces
}

export function iou(a: DetectedFace, b: DetectedFace): number {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const union = a.width * a.height + b.width * b.height - inter
  return union <= 0 ? 0 : inter / union
}

/** Greedy non-maximum suppression: keep the best box, drop everything overlapping it. */
export function nms(faces: DetectedFace[], maxIou = 0.3): DetectedFace[] {
  const kept: DetectedFace[] = []
  for (const f of [...faces].sort((p, q) => q.score - p.score)) {
    if (!kept.some((g) => iou(f, g) > maxIou)) kept.push(f)
  }
  return kept
}
