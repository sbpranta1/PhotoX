// Justified ("Google Photos style") layout: rows fill the full width, every photo keeps its aspect ratio.
export type Box = { x: number; y: number; w: number; h: number }

export function justify(aspects: number[], width: number, target: number, gap: number): { boxes: Box[]; height: number } {
  const boxes: Box[] = []
  let y = 0
  let row: number[] = []
  let sum = 0
  const flush = (h: number, stretch: boolean) => {
    let x = 0
    const scale = stretch ? (width - gap * (row.length - 1)) / (sum * h) : 1
    row.forEach((i, k) => {
      const w = k === row.length - 1 && stretch ? width - x : aspects[i]! * h * scale
      boxes[i] = { x, y, w, h }
      x += w + gap
    })
    y += h + gap
    row = []; sum = 0
  }
  for (let i = 0; i < aspects.length; i++) {
    row.push(i)
    sum += aspects[i]!
    const h = (width - gap * (row.length - 1)) / sum
    if (h <= target) flush(h, true)
  }
  if (row.length) flush(Math.min(target, (width - gap * (row.length - 1)) / sum), false)
  return { boxes, height: Math.max(0, y - gap) }
}

export const aspectOf = (w: number | null | undefined, h: number | null | undefined) => {
  if (!w || !h) return 1
  return Math.min(3, Math.max(0.4, w / h))
}

export function rowTarget(width: number) {
  if (width < 480) return 110
  if (width < 900) return 160
  if (width < 1600) return 220
  return 260
}

/** Height guess for a month that has not loaded yet, so the scrollbar and scrubber stay roughly right. */
export function estimateHeight(count: number, width: number) {
  const t = rowTarget(width)
  const perRow = Math.max(1, Math.floor(width / (t * 1.3)))
  const rows = Math.ceil(count / perRow)
  const days = Math.min(count, Math.ceil(count / 6))
  return 56 + rows * (t + 4) + days * 40
}
