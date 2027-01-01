/**
 * Collages: 2 to 9 photos on one picture, in one of a few layouts per count (like Google Photos' collage
 * templates). Layouts are rows of cells in a unit square; the app draws its live preview from the same
 * numbers (GET /create/options), so what you see is what gets saved.
 */
import sharp, { type Sharp } from 'sharp'

export type Cell = { x: number; y: number; w: number; h: number }
export type CollageTemplate = { id: string; count: number; cells: Cell[] }

/** Space between photos and around the edge, as a share of the picture's side. */
export const GUTTER = 0.012
export const COLLAGE_SIZE = 2400

/** Rows of cells: `rows[i]` photos side by side in row i, rows `weights[i]` tall. */
function rowsLayout(rows: number[], weights: number[] = rows.map((n) => (n === 1 && rows.length > 1 ? 1.5 : 1))): Cell[] {
  const total = weights.reduce((a, b) => a + b, 0)
  const cells: Cell[] = []
  let y = 0
  rows.forEach((n, i) => {
    const h = weights[i]! / total
    for (let c = 0; c < n; c++) cells.push({ x: c / n, y, w: 1 / n, h })
    y += h
  })
  return cells
}
/** The same, turned on its side: columns of cells. */
const colsLayout = (cols: number[], weights?: number[]) => rowsLayout(cols, weights).map((c) => ({ x: c.y, y: c.x, w: c.h, h: c.w }))

const LAYOUTS: Record<number, Cell[][]> = {
  2: [colsLayout([1, 1]), rowsLayout([1, 1]), colsLayout([1, 1], [1.6, 1])],
  3: [colsLayout([1, 2], [1.3, 1]), rowsLayout([1, 2], [1.3, 1]), colsLayout([1, 1, 1]), rowsLayout([1, 1, 1])],
  4: [rowsLayout([2, 2]), colsLayout([1, 3], [1.6, 1]), rowsLayout([1, 3], [1.6, 1]), rowsLayout([3, 1], [1, 1.6])],
  5: [rowsLayout([2, 3]), rowsLayout([3, 2]), colsLayout([2, 3]), rowsLayout([1, 4], [1.5, 1])],
  6: [rowsLayout([2, 2, 2]), rowsLayout([3, 3]), rowsLayout([1, 2, 3], [1.4, 1, 1])],
  7: [rowsLayout([2, 3, 2]), rowsLayout([3, 1, 3], [1, 1.5, 1]), rowsLayout([1, 3, 3], [1.5, 1, 1])],
  8: [rowsLayout([3, 2, 3]), rowsLayout([2, 2, 2, 2]), rowsLayout([4, 4])],
  9: [rowsLayout([3, 3, 3]), rowsLayout([2, 3, 4]), rowsLayout([4, 1, 4], [1, 1.6, 1])],
}

export const COLLAGE_TEMPLATES: readonly CollageTemplate[] = Object.entries(LAYOUTS).flatMap(([n, list]) =>
  list.map((cells, i) => ({ id: `${n}-${i + 1}`, count: Number(n), cells: cells.map((c) => ({ x: r4(c.x), y: r4(c.y), w: r4(c.w), h: r4(c.h) })) })))
function r4(v: number) { return Math.round(v * 10000) / 10000 }

export const templatesFor = (count: number) => COLLAGE_TEMPLATES.filter((t) => t.count === count)
export const collageTemplate = (id: string | undefined, count: number) => templatesFor(count).find((t) => t.id === id) ?? templatesFor(count)[0] ?? null

/** Pixel rectangles of the cells on a `size` square, gutters taken out (shared edges get one gutter). */
export function cellRects(t: CollageTemplate, size = COLLAGE_SIZE) {
  const g = Math.round(GUTTER * size)
  const inner = size - g
  return t.cells.map((c) => {
    const left = Math.round(g + c.x * inner), top = Math.round(g + c.y * inner)
    const right = Math.round(g + (c.x + c.w) * inner) - g, bottom = Math.round(g + (c.y + c.h) * inner) - g
    return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
  })
}

/** Render to JPEG. Each photo fills its cell, cropped around what matters most in it. */
export async function renderCollage(photos: Sharp[], t: CollageTemplate, background: 'white' | 'black' = 'white', size = COLLAGE_SIZE): Promise<Buffer> {
  if (photos.length !== t.count) throw new Error(`Template ${t.id} needs ${t.count} photos, got ${photos.length}`)
  const rects = cellRects(t, size)
  const layers = await Promise.all(rects.map(async (r, i) => ({
    input: await photos[i]!.clone().resize(r.width, r.height, { fit: 'cover', position: sharp.strategy.attention }).removeAlpha().png({ compressionLevel: 1 }).toBuffer(),
    left: r.left, top: r.top,
  })))
  const bg = background === 'black' ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 }
  return sharp({ create: { width: size, height: size, channels: 3, background: bg } }).composite(layers).jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer()
}
