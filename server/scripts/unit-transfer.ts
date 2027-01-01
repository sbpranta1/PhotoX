/**
 * Giving photos to another person moves exactly what it should: the rows, their faces (as unknown faces),
 * search vectors and Live Photo halves; and leaves the old owner's albums, links, names and corrections.
 *   bun scripts/unit-transfer.ts
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'photox-transfer-'))
process.env.PHOTOX_DATA_DIR = dir
process.env.PHOTOX_DEV_PASSPHRASE = 'transfer test passphrase 1'

const dbModule = await import('../src/db')
const { schema, initDb, closeDb } = dbModule
const { eq, inArray } = await import('drizzle-orm')
await initDb()
const { db } = dbModule
const { transferAssets, SKIP } = await import('../src/lib/transfer')

let passed = 0, failed = 0
const check = (name: string, ok: unknown, extra?: unknown) => {
  if (ok) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}`, extra ?? '') }
}

const [loc] = await db.insert(schema.storageLocations).values({ name: 'test', path: join(dir, 'library'), isDefault: true }).returning()
const user = async (email: string, quotaBytes: number | null = null) =>
  (await db.insert(schema.users).values({ email, name: email.split('@')[0]!, passwordHash: 'x', role: 'user', quotaBytes }).returning())[0]!
const from = await user('from@family.test'), to = await user('to@family.test'), tiny = await user('tiny@family.test', 150)
let n = 0
const asset = async (ownerId: string, extra: Partial<typeof schema.assets.$inferInsert> = {}) => {
  n++
  return (await db.insert(schema.assets).values({
    ownerId, type: 'image', status: 'ready', originalFilename: `p${n}.jpg`, mimeType: 'image/jpeg', sizeBytes: 100,
    checksum: `sum-${n}`, storageLocationId: loc!.id, originalPath: `originals/p${n}.jpg`, takenAt: '2026-01-01T00:00:00', ...extra,
  }).returning())[0]!
}
const get = async (id: string) => (await db.select().from(schema.assets).where(eq(schema.assets.id, id)))[0]!

// A photo with everything hanging off it.
const photo = await asset(from.id, { description: 'Beach day', isFavorite: true, edits: { rotate: 90 } })
const [fromAlbum] = await db.insert(schema.albums).values({ ownerId: from.id, title: 'Old owner', coverAssetId: photo.id }).returning()
const [toAlbum] = await db.insert(schema.albums).values({ ownerId: to.id, title: 'New owner shared album' }).returning()
await db.insert(schema.albumAssets).values([{ albumId: fromAlbum!.id, assetId: photo.id }, { albumId: toAlbum!.id, assetId: photo.id }])
const [link] = await db.insert(schema.sharedLinks).values({ ownerId: from.id, tokenHash: 'h', tokenEnc: 'x', type: 'assets' }).returning()
await db.insert(schema.sharedLinkAssets).values({ linkId: link!.id, assetId: photo.id })
const [person] = await db.insert(schema.people).values({ ownerId: from.id, name: 'Grandma' }).returning()
const [face] = await db.insert(schema.faces).values({ assetId: photo.id, ownerId: from.id, personId: person!.id, isConfirmed: true, x: 0, y: 0, w: 0.1, h: 0.1, score: 0.9, landmarks: [], embedding: 'x' }).returning()
const [other] = await db.insert(schema.people).values({ ownerId: from.id, name: 'Not her' }).returning()
await db.insert(schema.faceRejections).values({ faceId: face!.id, personId: other!.id })
await db.update(schema.people).set({ coverFaceId: face!.id }).where(eq(schema.people.id, person!.id))
await db.insert(schema.assetEmbeddings).values({ assetId: photo.id, ownerId: from.id, model: 'm', vector: 'v' })

// A Live Photo: the still and its motion half.
const motion = await asset(from.id, { type: 'video', mimeType: 'video/quicktime', isLiveMotion: true, sizeBytes: 50 })
const still = await asset(from.id, { livePhotoVideoId: motion.id })
const locked = await asset(from.id, { isLocked: true })
const trashed = await asset(from.id, { deletedAt: new Date() })
const theirs = await asset(to.id)
const heldByTo = await asset(to.id, { checksum: 'shared-file' })
const dupe = await asset(from.id, { checksum: 'shared-file' })
const missing = crypto.randomUUID()

const r = await transferAssets([photo.id, still.id, motion.id, locked.id, trashed.id, theirs.id, dupe.id, missing], to)
const reason = (id: string) => r.skipped.find((s) => s.id === id)?.reason
check('two items moved (the photo and the Live Photo)', r.moved === 2 && r.movedIds.includes(photo.id) && r.movedIds.includes(still.id), r)
check('the quota counts the motion half too', r.bytes === 250, r.bytes)
check('Locked folder: skipped', reason(locked.id) === SKIP.locked)
check('Trash: skipped', reason(trashed.id) === SKIP.trashed)
check('already theirs: skipped', reason(theirs.id) === SKIP.theirs)
check('a file they already have: skipped', reason(dupe.id) === SKIP.duplicate)
check('an unknown id: skipped', reason(missing) === SKIP.missing)
check('the motion half selected with its still says nothing', !reason(motion.id), r.skipped)

const p2 = await get(photo.id)
check('the photo is theirs, with its caption, favorite and edits', p2.ownerId === to.id && p2.description === 'Beach day' && p2.isFavorite && (p2.edits as any)?.rotate === 90, p2)
check('the motion half went with its still', (await get(motion.id)).ownerId === to.id && (await get(still.id)).livePhotoVideoId === motion.id)
check('locked, trashed and duplicate items stay put', (await get(locked.id)).ownerId === from.id && (await get(trashed.id)).ownerId === from.id && (await get(dupe.id)).ownerId === from.id)
const inAlbums = (await db.select().from(schema.albumAssets).where(eq(schema.albumAssets.assetId, photo.id))).map((x) => x.albumId)
check("it left the old owner's album but stays in the new owner's", inAlbums.length === 1 && inAlbums[0] === toAlbum!.id, inAlbums)
check("the old album's cover is cleared", (await db.select().from(schema.albums).where(eq(schema.albums.id, fromAlbum!.id)))[0]!.coverAssetId === null)
check("the old owner's public link no longer shows it", !(await db.select().from(schema.sharedLinkAssets).where(eq(schema.sharedLinkAssets.assetId, photo.id))).length)
const f2 = (await db.select().from(schema.faces).where(eq(schema.faces.id, face!.id)))[0]!
check('the face is an unknown face of the new owner', f2.ownerId === to.id && f2.personId === null && f2.isConfirmed === false, f2)
check("the old owner's correction for it is gone", !(await db.select().from(schema.faceRejections).where(eq(schema.faceRejections.faceId, face!.id))).length)
const p = (await db.select().from(schema.people).where(eq(schema.people.id, person!.id)))[0]!
check("the old owner keeps the name, not the face as a cover", p.name === 'Grandma' && p.ownerId === from.id && p.coverFaceId === null, p)
check('the search vector follows the photo', (await db.select().from(schema.assetEmbeddings).where(eq(schema.assetEmbeddings.assetId, photo.id)))[0]!.ownerId === to.id)

// Quota: refused as a whole, nothing half-moved.
const a1 = await asset(from.id), a2 = await asset(from.id)
let refused: any = null
try { await transferAssets([a1.id, a2.id], tiny) } catch (e) { refused = e }
check('over their quota: refused with a 413', refused?.status === 413 && /quota/.test(refused.message), refused?.message)
check('...and nothing moved', (await db.select().from(schema.assets).where(inArray(schema.assets.id, [a1.id, a2.id]))).every((x) => x.ownerId === from.id))
const one = await transferAssets([a1.id], tiny)
check('one item still fits', one.moved === 1 && (await get(a1.id)).ownerId === tiny.id, one)

// Two people's copies of one file selected together: the first moves, the second can't become a double.
const c1 = await asset(from.id, { checksum: 'twin' }), c2 = await asset(tiny.id, { checksum: 'twin' })
const tw = await transferAssets([c1.id, c2.id], to)
check('two copies of one file: one moves, one is skipped', tw.moved === 1 && tw.skipped.length === 1 && tw.skipped[0]!.reason === SKIP.duplicate, tw)

// Only a motion half, on its own.
const lone = await asset(from.id, { isLiveMotion: true })
check('a motion half on its own is explained, not moved', (await transferAssets([lone.id], to)).skipped[0]?.reason === SKIP.motion)
check('nothing to move is not an error', (await transferAssets([], to)).moved === 0)

console.log(`\n${passed} passed, ${failed} failed`)
await closeDb()
process.exit(failed ? 1 : 0)
