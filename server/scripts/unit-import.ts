// Unit tests for importing old libraries (Takeout / Apple data copy). Run: bun scripts/unit-import.ts
// Covers the name and metadata rules on their own, and the archive reader against archives built here,
// including the hostile ones (path traversal, a bomb, nested archives, oversized sidecars).
import { mkdtemp, rm, mkdir, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createWriteStream } from 'node:fs'
import yazl from 'yazl'
import { crc32 } from 'node:zlib'
import {
  listFolder, normaliseEntryPath, readSidecar, walkArchive, type ArchiveEntry, ArchiveError, MAX_SIDECAR_BYTES,
} from '../src/lib/archive'
import { emptyIndex, lookupMeta } from '../src/lib/importer'
import {
  editedOriginal, folderRole, isAlbumMetadata, isDeletedFolder, isPhotoDetailsCsv, parseAlbumCsv,
  parseAlbumMetadata, parseAppleDate, parseCsv, parsePhotoDetailsCsv, parsePhotoSidecar, sidecarTarget,
} from '../src/media/importmeta'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}

// --- Takeout sidecar names
const target = (s: string) => sidecarTarget(s)?.name
t('plain sidecar', target('IMG_1234.jpg.json') === 'IMG_1234.jpg', target('IMG_1234.jpg.json'))
t('supplemental-metadata sidecar', target('IMG_1234.jpg.supplemental-metadata.json') === 'IMG_1234.jpg', target('IMG_1234.jpg.supplemental-metadata.json'))
t('truncated to .supplemental-metad', target('IMG_20190101_123456789.jpg.supplemental-metad.json') === 'IMG_20190101_123456789.jpg', target('IMG_20190101_123456789.jpg.supplemental-metad.json'))
t('truncated to .suppl', target('IMG_1234.jpg.suppl.json') === 'IMG_1234.jpg', target('IMG_1234.jpg.suppl.json'))
t('truncated to .s', target('IMG_1234.jpg.s.json') === 'IMG_1234.jpg', target('IMG_1234.jpg.s.json'))
t('moved duplicate marker', target('IMG_1234.jpg(1).json') === 'IMG_1234(1).jpg', target('IMG_1234.jpg(1).json'))
t('duplicate marker with supplemental suffix', target('IMG_1234.jpg.supplemental-metadata(2).json') === 'IMG_1234(2).jpg', target('IMG_1234.jpg.supplemental-metadata(2).json'))
t('a truncated name is flagged for prefix matching', sidecarTarget('IMG_1234.jpg.suppl.json')?.truncated === true)
t('a complete name is not', sidecarTarget('IMG_1234.jpg.supplemental-metadata.json')?.truncated === false)
t('album metadata is not a photo sidecar target', target('metadata.json') === 'metadata')
t('a non-json name is refused', sidecarTarget('IMG_1234.jpg') === null)
t('a .heic sidecar works too', target('IMG_0001.HEIC.supplemental-metadata.json') === 'IMG_0001.HEIC')

// --- edited copies (localised)
t('-edited is an edited copy', editedOriginal('IMG_1234-edited.jpg') === 'IMG_1234.jpg', editedOriginal('IMG_1234-edited.jpg'))
t('-bearbeitet too', editedOriginal('IMG_1234-bearbeitet.jpg') === 'IMG_1234.jpg')
t('-modifie too', editedOriginal('IMG_1234-modifie.jpg') === 'IMG_1234.jpg')
t('-editado too', editedOriginal('IMG_1234-editado.JPG') === 'IMG_1234.JPG')
t('a hyphen in the name is not an edit', editedOriginal('holiday-beach.jpg') === null)
t('the original itself is not an edit', editedOriginal('IMG_1234.jpg') === null)

// --- album metadata names and folder roles
t('metadata.json', isAlbumMetadata('metadata.json'))
t('Metadaten.json', isAlbumMetadata('Metadaten.json'))
t('metadonnees.json', isAlbumMetadata('metadonnees.json'))
t('metadata(1).json', isAlbumMetadata('metadata(1).json'))
t('a photo sidecar is not album metadata', !isAlbumMetadata('IMG_1234.jpg.json'))
t('"Photos from 2019" is a year folder', folderRole('Photos from 2019', false) === 'year')
t('"Fotos von 2019" is a year folder', folderRole('Fotos von 2019', false) === 'year')
t('"写真: 2019" is a year folder', folderRole('写真: 2019', false) === 'year')
t('a year-named folder with album metadata is an album', folderRole('Summer 2019', true) === 'album')
t('Archive folder', folderRole('Archive', false) === 'archive')
t('Papierkorb folder', folderRole('Papierkorb', false) === 'trash')
t('Bin folder', folderRole('Bin', false) === 'trash')
t('an ordinary folder is an album', folderRole('Trip to Reno', false) === 'album')

// --- sidecar contents
{
  const j = JSON.stringify({
    title: 'IMG_1234.jpg', description: ' Sunset  ', photoTakenTime: { timestamp: '1562000000' },
    geoDataExif: { latitude: 39.5296, longitude: -119.8138 }, geoData: { latitude: 0, longitude: 0 },
    favorited: true, archived: false, trashed: false,
  })
  const m = parsePhotoSidecar(j)!
  t('sidecar timestamp (UTC seconds)', m.takenAtMs === 1562000000000, m.takenAtMs)
  t('sidecar EXIF geo wins over the edited one', m.latitude === 39.5296 && m.longitude === -119.8138, m)
  t('sidecar caption', m.description === 'Sunset', m.description)
  t('sidecar favourite', m.favorite === true && m.archived === false && m.trashed === false, m)
  const zero = parsePhotoSidecar(JSON.stringify({ geoData: { latitude: 0, longitude: 0 }, geoDataExif: { latitude: 0, longitude: 0 } }))!
  t('0,0 means no location', zero.latitude === undefined, zero)
  const fallback = parsePhotoSidecar(JSON.stringify({ geoData: { latitude: 1.5, longitude: 2.5 } }))!
  t('geoData is used when geoDataExif is empty', fallback.latitude === 1.5, fallback)
  t('junk JSON is refused', parsePhotoSidecar('{not json') === null)
  const al = parseAlbumMetadata(JSON.stringify({ title: 'Trip to Reno', description: 'Nevada' }))!
  t('album metadata', al.title === 'Trip to Reno' && al.description === 'Nevada', al)
}

// --- Apple CSVs
{
  const rows = parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n\r\n"multi\nline",2\n')
  t('CSV quotes, commas and newlines', JSON.stringify(rows) === JSON.stringify([['a', 'b'], ['x,1', 'he said "hi"'], ['multi\nline', '2']]), rows)
  t('a BOM is ignored', parseCsv('\uFEFFimgName\nIMG_1.JPG\n')[0]![0] === 'imgName')
}
t('Photo Details.csv', isPhotoDetailsCsv('Photo Details.csv'))
t('Photo Details-1.csv', isPhotoDetailsCsv('Photo Details-1.csv'))
t('an album CSV is not the details CSV', !isPhotoDetailsCsv('Holiday.csv'))
t('Recently Deleted folder', isDeletedFolder('Recently Deleted'))
{
  const csv = [
    'imgName,fileChecksum,favorite,hidden,deleted,originalCreationDate,viewCount,importDate',
    'IMG_0001.HEIC,abc,yes,no,no,"December 26, 2024 10:33:21 PM UTC",3,x',
    'IMG_0002.JPG,def,no,yes,no,2024-07-04 18:30:00 UTC,1,x',
    'IMG_0003.JPG,ghi,no,no,yes,,0,x',
  ].join('\n')
  const m = parsePhotoDetailsCsv(csv)
  t('CSV rows are keyed by lower-cased name', m.has('img_0001.heic') && m.size === 3, [...m.keys()])
  t('favorite=yes -> favourite', m.get('img_0001.heic')!.favorite === true)
  t('hidden=yes -> archived', m.get('img_0002.jpg')!.archived === true && m.get('img_0002.jpg')!.favorite === false)
  t('deleted=yes -> skipped', m.get('img_0003.jpg')!.trashed === true)
  t('Apple long date', m.get('img_0001.heic')!.takenAtMs === Date.UTC(2024, 11, 26, 22, 33, 21), m.get('img_0001.heic')!.takenAtMs)
  t('Apple ISO-ish date', m.get('img_0002.jpg')!.takenAtMs === Date.UTC(2024, 6, 4, 18, 30, 0))
  t('an empty date is left to EXIF', m.get('img_0003.jpg')!.takenAtMs === undefined)
  t('a CSV with no imgName column is ignored', parsePhotoDetailsCsv('a,b\n1,2\n').size === 0)
}
t('Apple AM/PM midnight', parseAppleDate('Jan 1, 2020 12:15:00 AM') === Date.UTC(2020, 0, 1, 0, 15, 0))
t('Apple date with an offset', parseAppleDate('2024-07-04T18:30:00+02:00') === Date.UTC(2024, 6, 4, 16, 30, 0), parseAppleDate('2024-07-04T18:30:00+02:00'))
t('an unreadable date gives up', parseAppleDate('sometime last summer') === undefined)
t('album CSV names', JSON.stringify(parseAlbumCsv('imgName\nIMG_1.JPG\nIMG_2.JPG\nIMG_1.JPG\n')) === JSON.stringify(['IMG_1.JPG', 'IMG_2.JPG']))
t('a headerless album CSV still works', parseAlbumCsv('IMG_9.JPG\n').length === 1)

// --- index lookup, including truncated sidecar names
{
  const ix = emptyIndex()
  ix.meta['img_1234.jpg'] = { favorite: true }
  ix.meta['a-very-long-name-that-was-cut.jp'] = { favorite: false, description: 'cut' }
  ix.partial.push('a-very-long-name-that-was-cut.jp')
  t('exact name match', lookupMeta(ix, 'IMG_1234.jpg')?.favorite === true)
  t('truncated sidecar matches by prefix', lookupMeta(ix, 'a-very-long-name-that-was-cut.jpg')?.description === 'cut')
  t('an unrelated name matches nothing', lookupMeta(ix, 'other.jpg') === undefined)
}

// --- entry path normalisation
t('a plain path is kept', normaliseEntryPath('Takeout/Google Photos/x.jpg') === 'Takeout/Google Photos/x.jpg')
t('backslashes become slashes', normaliseEntryPath('Takeout\\Google Photos\\x.jpg') === 'Takeout/Google Photos/x.jpg')
t('a leading slash is dropped', normaliseEntryPath('/etc/passwd') === 'etc/passwd')
t('".." is refused', normaliseEntryPath('../../etc/passwd') === null)
t('".." in the middle is refused', normaliseEntryPath('a/../../b.jpg') === null)
t('a drive letter is refused', normaliseEntryPath('C:/Windows/x.jpg') === null)
t('a UNC path is refused', normaliseEntryPath('//server/share/x.jpg') === null)
t('an empty name is refused', normaliseEntryPath('/') === null)

// --- the archive reader, against zips built here
const dir = await mkdtemp(join(tmpdir(), 'photox-import-'))
const zipTo = async (name: string, entries: [string, Buffer | string][], opts: { compress?: boolean; dirs?: string[] } = {}) => {
  const z = new yazl.ZipFile()
  for (const d of opts.dirs ?? []) z.addEmptyDirectory(d)
  for (const [p, data] of entries) z.addBuffer(Buffer.isBuffer(data) ? data : Buffer.from(data), p, { compress: opts.compress ?? false })
  z.end()
  const path = join(dir, name)
  await pipeline(z.outputStream as Readable, createWriteStream(path))
  return path
}
// yazl refuses to write hostile names, so build those zips by hand (stored, no compression).
const rawZip = async (name: string, entries: [string, string][]) => {
  const locals: Buffer[] = [], central: Buffer[] = []
  let off = 0
  for (const [p, text] of entries) {
    const nm = Buffer.from(p, 'utf8'), data = Buffer.from(text, 'utf8'), crc = crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28)
    ch.writeUInt32LE(off, 42)
    locals.push(lh, nm, data); central.push(ch, nm)
    off += lh.length + nm.length + data.length
  }
  const cd = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16)
  const path = join(dir, name)
  await writeFile(path, Buffer.concat([...locals, cd, eocd]))
  return path
}
const collect = async (path: string, kind: 'zip' | 'tar' | 'file' = 'zip', name = 'a.zip') => {
  const seen: { path: string; size: number; text: string }[] = []
  await walkArchive({ path, plain: true }, kind, name, async (e: ArchiveEntry) => {
    const parts: Buffer[] = []
    for await (const chunk of await e.open()) parts.push(Buffer.from(chunk))
    seen.push({ path: e.path, size: e.size, text: Buffer.concat(parts).toString('utf8') })
  })
  return seen
}

{
  const p = await zipTo('plain.zip', [
    ['Takeout/Google Photos/Photos from 2019/IMG_1.jpg', 'one'],
    ['__MACOSX/Takeout/._IMG_1.jpg', 'junk'],
    ['Takeout/Google Photos/.DS_Store', 'junk'],
    ['Takeout/Google Photos/Trip/inner.zip', 'nested'],
    ['Takeout/Google Photos/Trip/IMG_2.jpg', 'two'],
  ], { dirs: ['Takeout/Google Photos/Photos from 2019/'] })
  const seen = await collect(p)
  const names = seen.map((s) => s.path)
  t('zip entries are read with their bytes', seen.find((s) => s.path.endsWith('IMG_1.jpg'))?.text === 'one', seen)
  t('directories are skipped', !names.some((n) => n.endsWith('/')), names)
  t('__MACOSX and .DS_Store are skipped', !names.some((n) => /MACOSX|DS_Store/.test(n)), names)
  t('a nested archive is ignored', !names.some((n) => n.endsWith('inner.zip')), names)
  t('the rest still comes through', names.length === 2, names)
}
{
  const p = await rawZip('hostile.zip', [
    ['../../escape.jpg', 'bad'],
    ['/etc/passwd', 'bad'],
    ['C:/Windows/evil.jpg', 'bad'],
    ['ok/IMG_1.jpg', 'good'],
  ])
  const seen = await collect(p, 'zip', 'hostile.zip')
  const names = seen.map((s) => s.path)
  t('a path-traversal entry never reaches the visitor', !names.some((n) => n.includes('escape')), names)
  t('an absolute entry is rewritten or dropped, never absolute', !names.some((n) => n.startsWith('/') || /^[a-zA-Z]:/.test(n)), names)
  t('the safe entry in a hostile zip still comes through', names.includes('ok/IMG_1.jpg'), names)
}
{
  // Deflate makes 150 MB of zeros tiny; the reader refuses to unpack more than its budget.
  const p = await zipTo('bomb.zip', [['bomb.bin', Buffer.alloc(150 * 1024 * 1024)]], { compress: true })
  let msg = ''
  try { await collect(p) } catch (e: any) { msg = e instanceof ArchiveError ? e.message : `wrong error type: ${e}` }
  t('a zip bomb is cut off', /expands to far more/.test(msg), msg)
}
{
  const big = 'x'.repeat(MAX_SIDECAR_BYTES + 10)
  const p = await zipTo('sidecars.zip', [['a/IMG_1.jpg.json', '{"favorited":true}'], ['a/IMG_2.jpg.json', big]])
  const got: Record<string, string | null> = {}
  await walkArchive({ path: p, plain: true }, 'zip', 'sidecars.zip', async (e) => { got[e.name] = await readSidecar(e) })
  t('a normal sidecar is read', got['IMG_1.jpg.json'] === '{"favorited":true}')
  t('an oversized sidecar is refused', got['IMG_2.jpg.json'] === null, got['IMG_2.jpg.json']?.length)
}
{
  const p = join(dir, 'single.jpg')
  await writeFile(p, 'jpegbytes')
  const seen = await collect(p, 'file', 'single.jpg')
  t('a loose file is one entry', seen.length === 1 && seen[0]!.path === 'single.jpg' && seen[0]!.text === 'jpegbytes', seen)
}
{
  const p = await zipTo('stop.zip', [['a.jpg', '1'], ['b.jpg', '2'], ['c.jpg', '3']])
  let n = 0
  await walkArchive({ path: p, plain: true }, 'zip', 'stop.zip', async () => { n++; return false })
  t('returning false stops the walk (cancel)', n === 1, n)
}
{
  const p = await zipTo('broken.zip', [['a.jpg', '1']])
  await writeFile(p, Buffer.from('this is not a zip at all'))
  let msg = ''
  try { await collect(p) } catch (e: any) { msg = e instanceof ArchiveError ? e.message : `wrong error type: ${e}` }
  t('a file that is not a zip fails cleanly', /Not a readable zip/.test(msg), msg)
}

// --- the server import folder
{
  const root = join(dir, 'folder')
  await mkdir(join(root, 'sub'), { recursive: true })
  await writeFile(join(root, 'part1.zip'), 'z')
  await writeFile(join(root, 'sub', 'IMG_1.jpg'), 'j')
  await writeFile(join(root, '.DS_Store'), 'junk')
  let linked = false
  try { await symlink(tmpdir(), join(root, 'outside'), 'junction'); linked = true } catch { /* needs privileges on Windows */ }
  const files = await listFolder(root)
  const rels = files.map((f) => f.relPath)
  t('folder scan finds archives and media', rels.includes('part1.zip') && rels.includes('sub/IMG_1.jpg'), rels)
  t('folder scan knows what is an archive', files.find((f) => f.relPath === 'part1.zip')?.kind === 'zip')
  t('folder scan skips system files', !rels.some((r) => r.includes('DS_Store')), rels)
  if (linked) t('folder scan refuses symlinks', !rels.some((r) => r.startsWith('outside')), rels)
  else console.log('SKIP  folder scan refuses symlinks (no privilege to create one here)')
}

await rm(dir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${failN} failed`)
process.exit(failN ? 1 : 0)
