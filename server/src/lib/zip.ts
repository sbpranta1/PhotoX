/** Streamed ZIP downloads of stored (encrypted) files. Each file is opened only when the ZIP reaches it. */
import { Readable } from 'node:stream'
import yazl from 'yazl'
import { openStored, type StoredFile } from './stored'

/** A Node stream of a stored file's plain bytes, opened lazily so a 10,000-file ZIP holds one file open at a time. */
function lazyPlainStream(path: string): Readable {
  let f: StoredFile | null = null
  let it: AsyncIterator<Uint8Array> | null = null
  return new Readable({
    async read() {
      try {
        if (!it) {
          f = await openStored(path)
          it = (f.stream() as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
        }
        const { value, done } = await it.next()
        if (done) { await f?.close(); f = null; this.push(null) } else this.push(Buffer.from(value))
      } catch (e) {
        this.destroy(e as Error)
      }
    },
    destroy(err, cb) {
      const h = f; f = null
      if (h) h.close().then(() => cb(err), () => cb(err))
      else cb(err)
    },
  })
}

export type ZipEntry = { path: string; name: string; size: number }

/** Unique names inside the archive: "a.jpg", "a (1).jpg", ... */
function uniqueName(used: Set<string>, base: string) {
  let name = base
  const dot = base.lastIndexOf('.')
  for (let n = 1; used.has(name.toLowerCase()); n++) name = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`
  used.add(name.toLowerCase())
  return name
}

export function zipResponse(entries: ZipEntry[], downloadName: string): Response {
  const zip = new yazl.ZipFile()
  const used = new Set<string>()
  for (const e of entries) zip.addReadStream(lazyPlainStream(e.path), uniqueName(used, e.name), { compress: false, size: e.size })
  zip.end()
  return new Response(Readable.toWeb(zip.outputStream as Readable) as ReadableStream, {
    headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${downloadName}"`, 'cache-control': 'no-store' },
  })
}
