import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset } from '../db/schema'
import { currentUser } from './auth'
import type { Ctx } from './context'
import { iHaveIt, partnerOf, partnerShared, type Partner } from './duo'
import { fail, notFound } from './errors'

export type AlbumRole = 'owner' | 'contributor' | 'viewer'

/** SQL condition: the asset row `a` is visible to `uid` through an album they own or were invited to. */
export const sharedWith = (uid: string, assetCol: SQL | typeof schema.assets.id = schema.assets.id) => sql`exists (
  select 1 from album_assets aa
  join albums al on al.id = aa.album_id
  left join album_members m on m.album_id = al.id and m.user_id = ${uid}
  where aa.asset_id = ${assetCol} and (al.owner_id = ${uid} or m.user_id is not null))`

/** The Locked folder is open: a signed-in browser/app session (not an API key) that entered the PIN recently. */
export function isUnlocked(c: Ctx): boolean {
  const until = c.get('lockedUntil')
  return c.get('authKind') === 'session' && !!until && until.getTime() > Date.now()
}

export function requireUnlocked(c: Ctx) {
  if (!isUnlocked(c)) fail(403, 'LOCKED', 'Unlock the Locked folder with your PIN first')
}

export type Scope = { uid: string; partner: Partner | null; unlocked: boolean }
export const scopeOf = async (c: Ctx): Promise<Scope> => {
  const uid = currentUser(c).id
  return { uid, partner: await partnerOf(uid), unlocked: isUnlocked(c) }
}

/** Rows the user may open by id: their own (locked ones only while unlocked), album-shared ones, and their Duo partner's shared library. */
export function viewableSql(s: Scope): SQL {
  const a = schema.assets
  return or(
    and(eq(a.ownerId, s.uid), s.unlocked ? undefined : eq(a.isLocked, false)),
    and(isNull(a.deletedAt), eq(a.isLocked, false), sharedWith(s.uid)),
    s.partner ? partnerShared(s.partner) : undefined,
  )!
}

export type Who = 'all' | 'mine' | 'partner'

/**
 * The library a person browses (timeline, search, map, memories, duplicates). Never trashed, locked or
 * Live Photo motion halves.
 * - 'mine': their own items (the "Me" tab).
 * - 'partner': everything the Duo partner shares, including files both have: each of them sees it in their
 *   own library and the file is stored once (the partner's tab, named after them).
 * - 'all': both, with a file both have listed once (their own copy).
 */
export function librarySql(s: Scope, who: Who = 'all', includeArchived = false): SQL {
  const a = schema.assets
  const mine = and(eq(a.ownerId, s.uid), isNull(a.deletedAt), eq(a.isLocked, false), includeArchived ? undefined : eq(a.isArchived, false))!
  const theirs = s.partner ? and(partnerShared(s.partner), sql`not ${iHaveIt(s.uid)}`)! : undefined
  const shared = s.partner ? partnerShared(s.partner) : undefined
  const who1 = who === 'mine' ? mine : who === 'partner' ? (shared ?? sql`false`) : (theirs ? or(mine, theirs)! : mine)
  // The motion half of a Live Photo belongs to its still, never to a listing of its own (media/live.ts).
  return and(who1, notMotion)!
}

/** Condition for "this row is a normal item", i.e. not the video half of a Live Photo. */
export const notMotion: SQL = eq(schema.assets.isLiveMotion, false)

export async function getViewableAsset(c: Ctx, id: string): Promise<Asset & { owned: boolean }> {
  const s = await scopeOf(c)
  const [a] = await db.select().from(schema.assets).where(and(eq(schema.assets.id, id), viewableSql(s))).limit(1)
  if (!a) notFound('Photo')
  return { ...a!, owned: a!.ownerId === s.uid }
}

export async function albumRole(uid: string, albumId: string): Promise<{ album: typeof schema.albums.$inferSelect; role: AlbumRole } | null> {
  const [r] = await db.select({ album: schema.albums, role: schema.albumMembers.role }).from(schema.albums)
    .leftJoin(schema.albumMembers, and(eq(schema.albumMembers.albumId, schema.albums.id), eq(schema.albumMembers.userId, uid)))
    .where(eq(schema.albums.id, albumId)).limit(1)
  if (!r) return null
  if (r.album.ownerId === uid) return { album: r.album, role: 'owner' }
  return r.role ? { album: r.album, role: r.role } : null
}
