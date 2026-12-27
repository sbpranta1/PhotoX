/**
 * Apple MakerNote reader: the ContentIdentifier (tag 0x0011) that ties the two halves of a Live Photo
 * together. The video half carries the same value in its QuickTime
 * `com.apple.quicktime.content.identifier` tag.
 *
 * Layout: "Apple iOS\0", two version bytes, the byte order mark "MM", then a big-endian TIFF IFD at
 * offset 14 whose value offsets are relative to the start of the maker note. Cameras and editors write
 * variations of this, so nothing here throws: an unreadable note simply has no identifier.
 */

const APPLE_HEADER = 'Apple iOS\0'
const UUIDISH = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/
const TAG_CONTENT_ID = 0x0011
/** Bytes per TIFF value type, indexed by type code (0 = unknown). */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]

const toBuffer = (v: unknown): Buffer | null => {
  if (Buffer.isBuffer(v)) return v
  if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength)
  if (Array.isArray(v) && v.every((n) => typeof n === 'number')) return Buffer.from(v as number[])
  return null
}

const ascii = (b: Buffer, start: number, len: number) =>
  start >= 0 && len > 0 && start + len <= b.length ? b.toString('latin1', start, start + len).replace(/\0.*$/, '').trim() : ''

/**
 * The Apple ContentIdentifier of an image, from the raw MakerNote bytes
 * (`exifr.parse(buf, { makerNote: true })` puts them in `makerNote`). Undefined when there is none.
 */
export function appleContentId(makerNote: unknown): string | undefined {
  const b = toBuffer(makerNote)
  if (!b || b.length < 16 || b.toString('latin1', 0, APPLE_HEADER.length) !== APPLE_HEADER) return undefined
  try {
    const count = b.readUInt16BE(14)
    if (count < 1 || count > 256 || 16 + count * 12 > b.length) return undefined
    const uuids = () => [...b.toString('latin1').matchAll(/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g)]
    for (let i = 0; i < count; i++) {
      const e = 16 + i * 12
      if (b.readUInt16BE(e) !== TAG_CONTENT_ID) continue
      const type = b.readUInt16BE(e + 2)
      const n = b.readUInt32BE(e + 4)
      const size = (TYPE_SIZE[type] ?? 0) * n
      if (type !== 2 || n < 2 || n > 128) return undefined
      // Short values sit in the entry itself; longer ones (a UUID always is) are pointed at.
      const offset = size <= 4 ? e + 8 : b.readUInt32BE(e + 8)
      const direct = ascii(b, offset, n)
      if (UUIDISH.test(direct)) return direct.toUpperCase()
      // Some writers store the offset relative to the whole TIFF block instead. The value is a UUID in
      // ASCII, so fall back to the first one at or after where the entry points.
      const found = uuids()
      const after = found.filter((m) => m.index >= offset)
      const pick = (after.length ? after : found)[0]
      return pick ? pick[0].toUpperCase() : undefined
    }
  } catch {
    return undefined
  }
  return undefined
}
