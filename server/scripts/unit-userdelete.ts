/**
 * Deleting an account really does leave nothing behind: fills a throwaway library with a row in every
 * table that belongs to a user, runs the user.delete work, and counts what is left.
 *   bun scripts/unit-userdelete.ts
 */
import { mkdtemp, writeFile, mkdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'photox-userdelete-'))
process.env.PHOTOX_DATA_DIR = dir
process.env.PHOTOX_DEV_PASSPHRASE = 'user delete test passphrase 1'

const dbModule = await import('../src/db')
const { schema, initDb, closeDb } = dbModule
const { sql, eq } = await import('drizzle-orm')
await initDb()
// `db` is only assigned by initDb(), so it is read after the call, not destructured before it.
const { db } = dbModule
const { deleteUserCompletely } = await import('../src/jobs/handlers')

let passed = 0, failed = 0
const check = (name: string, ok: unknown, extra?: unknown) => {
  if (ok) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}`, extra ?? '') }
}

const library = join(dir, 'library')
await mkdir(join(library, '.tmp'), { recursive: true })
const [loc] = await db.insert(schema.storageLocations).values({ name: 'test', path: library, isDefault: true }).returning()

const newUser = async (email: string) =>
  (await db.insert(schema.users).values({ email, name: email.split('@')[0]!, passwordHash: 'x', role: 'user' }).returning())[0]!

/** Every row that belongs to this person, in every table that references a user. */
async function fillLibrary(userId: string, tag: string) {
  const relative = async (name: string) => {
    const rel = join('originals', `${tag}-${name}`)
    await mkdir(join(library, 'originals'), { recursive: true })
    await writeFile(join(library, rel), `${tag} ${name}`)
    return rel
  }
  const [asset] = await db.insert(schema.assets).values({
    ownerId: userId, type: 'image', status: 'ready', originalFilename: `${tag}.jpg`, mimeType: 'image/jpeg', sizeBytes: 10,
    checksum: `${tag}-checksum`, storageLocationId: loc!.id, originalPath: await relative('a.jpg'), thumbPath: await relative('a-thumb.jpg'),
    takenAt: '2026-01-01T00:00:00',
  }).returning()
  const [album] = await db.insert(schema.albums).values({ ownerId: userId, title: `${tag}'s album` }).returning()
  await db.insert(schema.albumAssets).values({ albumId: album!.id, assetId: asset!.id })
  await db.insert(schema.albumActivity).values({ albumId: album!.id, userId, kind: 'comment', body: 'nice' })
  const [link] = await db.insert(schema.sharedLinks).values({
    ownerId: userId, tokenHash: `${tag}-token`, tokenEnc: 'x', type: 'album', albumId: album!.id,
  }).returning()
  await db.insert(schema.sharedLinkAssets).values({ linkId: link!.id, assetId: asset!.id })
  await db.insert(schema.sessions).values({ userId, tokenHash: `${tag}-session`, expiresAt: new Date(Date.now() + 3600_000) })
  await db.insert(schema.apiKeys).values({ userId, name: 'cli', prefix: 'photox_x', keyHash: `${tag}-key` })
  await db.insert(schema.passkeys).values({ userId, credentialId: `${tag}-cred`, publicKey: 'x', deviceName: 'Phone' })
  await db.insert(schema.recoveryCodes).values({ userId, codeHash: `${tag}-recovery` })
  await db.insert(schema.duplicateDismissals).values({ ownerId: userId, groupKey: `${tag}-group` })
  const [person] = await db.insert(schema.people).values({ ownerId: userId, name: 'Someone' }).returning()
  const [face] = await db.insert(schema.faces).values({
    assetId: asset!.id, ownerId: userId, personId: person!.id, x: 0.1, y: 0.1, w: 0.2, h: 0.2, score: 0.9, landmarks: [], embedding: 'x',
  }).returning()
  await db.insert(schema.faceRejections).values({ faceId: face!.id, personId: person!.id })
  const staging = join(library, '.tmp', `${tag}-upload`)
  await writeFile(staging, 'half an upload')
  await db.insert(schema.uploadSessions).values({ userId, filename: 'big.mov', sizeBytes: 99, storageLocationId: loc!.id, stagingPath: staging })
  await db.insert(schema.importSessions).values({ userId, source: 'google' })
  const [duo] = await db.insert(schema.duos).values({ invitedById: userId, status: 'active' }).returning()
  await db.insert(schema.duoMembers).values({ duoId: duo!.id, userId })
  return { asset: asset!, album: album!, staging }
}

const leaver = await newUser('leaver@family.test')
const stayer = await newUser('stayer@family.test')
const mine = await fillLibrary(leaver.id, 'leaver')
const theirs = await fillLibrary(stayer.id, 'stayer')

// The part that must survive: an album somebody else owns, which the leaver is only a member of.
await db.insert(schema.albumMembers).values({ albumId: theirs.album.id, userId: leaver.id, role: 'contributor' })
await db.insert(schema.albumMembers).values({ albumId: mine.album.id, userId: stayer.id, role: 'viewer' })
// And an invite the leaver sent: the invite itself outlives them, pointing at nobody.
await db.insert(schema.invites).values({
  email: 'guest@family.test', tokenHash: 'invite-token', createdById: leaver.id, expiresAt: new Date(Date.now() + 3600_000),
})

const userTables: [table: string, column: string][] = [
  ['assets', 'owner_id'],
  ['albums', 'owner_id'],
  ['album_activity', 'user_id'],
  ['album_members', 'user_id'],
  ['shared_links', 'owner_id'],
  ['sessions', 'user_id'],
  ['api_keys', 'user_id'],
  ['passkeys', 'user_id'],
  ['recovery_codes', 'user_id'],
  ['duplicate_dismissals', 'owner_id'],
  ['people', 'owner_id'],
  ['faces', 'owner_id'],
  ['upload_sessions', 'user_id'],
  ['import_sessions', 'user_id'],
  ['duo_members', 'user_id'],
  ['duos', 'invited_by_id'],
]
const rowsOf = async (userId: string) => {
  const out: Record<string, number> = {}
  for (const [table, column] of userTables) {
    const [r] = await dbModule.rows<{ n: number }>(sql.raw(`select count(*)::int as n from ${table} where ${column} = '${userId}'`))
    out[table] = Number(r?.n ?? 0)
  }
  return out
}

const before = await rowsOf(leaver.id)
check('every table that belongs to a user has a row to delete', userTables.every(([t]) => before[t]! > 0), before)
check('the leaver is a member of an album somebody else owns', before.album_members === 1, before)

await deleteUserCompletely(leaver.id)

const after = await rowsOf(leaver.id)
const leftOver = Object.entries(after).filter(([, n]) => n > 0)
check('nothing of the deleted account is left in any table', leftOver.length === 0, leftOver)
const [{ n: usersLeft }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.users).where(eq(schema.users.id, leaver.id))
check('the user row itself is gone', Number(usersLeft) === 0)

const kept = await rowsOf(stayer.id)
// Their membership of the deleted album goes with the album; everything else of theirs stays.
check('the other user keeps every row of their own', userTables.every(([t]) => t === 'album_members' || kept[t]! > 0), kept)
const [theirAlbum] = await db.select().from(schema.albums).where(eq(schema.albums.id, theirs.album.id))
check('an album the other user owns is still there', !!theirAlbum)
const [theirAsset] = await db.select().from(schema.assets).where(eq(schema.assets.id, theirs.asset.id))
check('photos in that album are untouched', !!theirAsset)
check('the other user is no longer a member of the deleted album', kept.album_members === 0, kept)

check('the half-finished upload file is gone from disk', !(await stat(mine.staging).catch(() => null)))
check('the other user\'s staging file is still there', !!(await stat(theirs.staging).catch(() => null)))
const theirOriginal = join(library, theirs.asset.originalPath)
check('the other user\'s original file is still there', !!(await stat(theirOriginal).catch(() => null)))
check('the deleted user\'s original file is gone', !(await stat(join(library, mine.asset.originalPath)).catch(() => null)))

// An invite they sent outlives them with no sender, rather than blocking the delete.
const [invite] = await db.select().from(schema.invites).where(eq(schema.invites.tokenHash, 'invite-token'))
check('an invite they sent survives, pointing at nobody', !!invite && invite.createdById === null, invite)

console.log(`\n${passed} passed, ${failed} failed`)
await closeDb()
process.exit(failed ? 1 : 0)
