/**
 * Give photos and videos to another person (an admin action). Files are encrypted with the one library
 * key, not per person, so nothing on disk is copied or re-encrypted: only rows change hands.
 *
 * What moves with an item: its date, place, description, edits, favorite and archive state, smart-search
 * vector, faces (as unknown faces of the new owner), and the motion half of a Live Photo.
 * What stays behind: its place in the old owner's albums and public links, and the names the old owner
 * gave its faces (their People are theirs).
 * Never moved: items in the Locked folder or the Trash, and files the new owner already has.
 */
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { db, schema } from '../db'
import type { Asset, User } from '../db/schema'
import { enqueue, hasActiveJob } from '../jobs/queue'
import { autoSaveToPartner, partnerOf } from './duo'
import { fail } from './errors'
import { usedBytes } from './ingest'
import { forgetTopics } from '../media/create/suggest'
import { invalidatePeople } from '../media/faces/index'
import { invalidateSmartIndex } from '../media/smart/index'

export const MAX_TRANSFER = 500

export type TransferSkip = { id: string; filename: string | null; reason: string }
export type TransferResult = { moved: number; movedIds: string[]; skipped: TransferSkip[]; bytes: number; from: string[] }

export const SKIP = {
  missing: 'Not found',
  trashed: 'In the Trash',
  locked: 'In the Locked folder',
  motion: 'The video half of a Live Photo (it moves with its photo)',
  theirs: 'Already theirs',
  duplicate: 'They already have this file',
} as const

/** An item and the rows that always travel with it (the motion half of a Live Photo). */
type Group = { still: Asset; rows: Asset[] }

export async function transferAssets(ids: string[], to: User): Promise<TransferResult> {
  const unique = [...new Set(ids)]
  const found = unique.length ? await db.select().from(schema.assets).where(inArray(schema.assets.id, unique)) : []
  const byId = new Map(found.map((a) => [a.id, a]))
  const skipped: TransferSkip[] = []
  const groups: Group[] = []
  const motionIds = [...new Set(found.map((a) => a.livePhotoVideoId).filter((x): x is string => !!x))]
  const motions = new Map((motionIds.length ? await db.select().from(schema.assets).where(inArray(schema.assets.id, motionIds)) : []).map((m) => [m.id, m]))
  const skip = (id: string, a: Asset | undefined, reason: string) => skipped.push({ id, filename: a?.originalFilename ?? null, reason })

  for (const id of unique) {
    const a = byId.get(id)
    if (!a) { skip(id, a, SKIP.missing); continue }
    if (a.isLiveMotion) {
      // Selected together with its still: the still brings it along, so say nothing.
      if (!found.some((s) => s.livePhotoVideoId === a.id)) skip(id, a, SKIP.motion)
      continue
    }
    if (a.deletedAt) { skip(id, a, SKIP.trashed); continue }
    if (a.isLocked) { skip(id, a, SKIP.locked); continue }
    if (a.ownerId === to.id) { skip(id, a, SKIP.theirs); continue }
    const motion = a.livePhotoVideoId ? motions.get(a.livePhotoVideoId) : undefined
    // Only a motion half that belongs to the same person travels; anything else is left where it is.
    const rows = motion && motion.ownerId === a.ownerId ? [a, motion] : [a]
    groups.push({ still: a, rows })
  }

  // One row per file per person: a file the new owner already has can't become a second row of theirs.
  const checksums = [...new Set(groups.flatMap((g) => g.rows.map((r) => r.checksum)))]
  const held = new Set(checksums.length
    ? (await db.select({ c: schema.assets.checksum }).from(schema.assets).where(and(eq(schema.assets.ownerId, to.id), inArray(schema.assets.checksum, checksums)))).map((r) => r.c)
    : [])
  const seen = new Set<string>()
  const moving: Group[] = []
  for (const g of groups) {
    // Two selected items with the same file (two people's copies): only the first can move.
    if (g.rows.some((r) => held.has(r.checksum) || seen.has(r.checksum))) { skip(g.still.id, g.still, SKIP.duplicate); continue }
    for (const r of g.rows) seen.add(r.checksum)
    moving.push(g)
  }

  const rowIds = moving.flatMap((g) => g.rows.map((r) => r.id))
  const bytes = moving.reduce((n, g) => n + g.rows.reduce((m, r) => m + r.sizeBytes, 0), 0)
  if (to.quotaBytes != null && rowIds.length) {
    const used = await usedBytes(to.id)
    if (used + bytes > to.quotaBytes) {
      fail(413, 'QUOTA_EXCEEDED', `${to.name} would go over their storage quota: this needs ${fmt(bytes)} and they have ${fmt(Math.max(0, to.quotaBytes - used))} left. Raise their quota first, or move fewer items.`)
    }
  }
  const from = [...new Set(moving.map((g) => g.still.ownerId))]
  if (!rowIds.length) return { moved: 0, movedIds: [], skipped, bytes: 0, from }

  let facesMoved = 0
  await db.transaction(async (tx) => {
    const now = new Date()
    const a = schema.assets
    await tx.update(a).set({ ownerId: to.id, updatedAt: now }).where(inArray(a.id, rowIds))
    // Albums and public links belong to whoever made them: the old owner's stop showing the item.
    // An album of the new owner's (or a shared one they own) keeps it.
    await tx.delete(schema.albumAssets).where(and(inArray(schema.albumAssets.assetId, rowIds),
      sql`${schema.albumAssets.albumId} in (select id from albums where owner_id <> ${to.id})`))
    await tx.update(schema.albums).set({ coverAssetId: null, updatedAt: now })
      .where(and(inArray(schema.albums.coverAssetId, rowIds), ne(schema.albums.ownerId, to.id)))
    await tx.delete(schema.sharedLinkAssets).where(and(inArray(schema.sharedLinkAssets.assetId, rowIds),
      sql`${schema.sharedLinkAssets.linkId} in (select id from shared_links where owner_id <> ${to.id})`))
    // Faces start over as unknown faces of the new owner; the old owner's names and corrections stay theirs.
    const faceRows = await tx.select({ id: schema.faces.id }).from(schema.faces).where(inArray(schema.faces.assetId, rowIds))
    const faceIds = faceRows.map((f) => f.id)
    if (faceIds.length) {
      await tx.delete(schema.faceRejections).where(inArray(schema.faceRejections.faceId, faceIds))
      await tx.update(schema.people).set({ coverFaceId: null, updatedAt: now }).where(inArray(schema.people.coverFaceId, faceIds))
      await tx.update(schema.faces).set({ ownerId: to.id, personId: null, isConfirmed: false }).where(inArray(schema.faces.id, faceIds))
    }
    facesMoved = faceIds.length
    await tx.update(schema.assetEmbeddings).set({ ownerId: to.id }).where(inArray(schema.assetEmbeddings.assetId, rowIds))
  })

  // Caches and follow-up work outside the transaction: none of it is needed for the move to be right.
  invalidateSmartIndex()
  for (const uid of [...from, to.id]) { forgetTopics(uid); invalidatePeople(uid) }
  if (facesMoved && !(await hasActiveJob('faces.cluster'))) await enqueue('faces.cluster', {}, { priority: -6 })
  // The new owner's Duo partner may save everything new automatically; a moved item counts as new,
  // unless that partner is who it was just taken from (the copy would put it straight back).
  const p = await partnerOf(to.id)
  if (p && !from.includes(p.id)) for (const g of moving) await autoSaveToPartner(g.still.id).catch(() => {})
  return { moved: moving.length, movedIds: moving.map((g) => g.still.id), skipped, bytes, from }
}

function fmt(n: number) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`
}
