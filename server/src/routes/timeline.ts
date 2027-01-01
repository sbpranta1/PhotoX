import { createRoute, z } from '@hono/zod-openapi'
import { router } from '../lib/router'
import { and, desc, eq, exists, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { db, schema } from '../db'
import { requireUser } from '../lib/auth'
import type { Ctx } from '../lib/context'
import { notFound } from '../lib/errors'
import { albumRole, librarySql, notMotion, requireUnlocked, scopeOf } from '../lib/access'
import { editedSize } from '../media/edits'
import { errors, isoLocal, json, secured } from './schemas'

export const timelineRoutes = router()
timelineRoutes.use('/timeline/*', requireUser)
const tags = ['Timeline']

const View = z.enum(['timeline', 'favorites', 'archive', 'trash', 'album', 'locked']).default('timeline')
export const WhoParam = z.enum(['all', 'mine', 'partner']).default('all')
  .openapi({ description: 'With a Duo: everything, only my items, or only my partner\'s shared items (timeline view)' })
const TimelineQuery = z.object({
  view: View,
  albumId: z.string().uuid().optional(),
  type: z.enum(['image', 'video']).optional(),
  who: WhoParam,
})

async function filterFor(c: Ctx, q: z.infer<typeof TimelineQuery>): Promise<SQL> {
  return and(await viewFilter(c, q), notMotion)!
}

/** Every view hides the motion half of a Live Photo (filterFor adds that), so this builds the rest. */
async function viewFilter(c: Ctx, q: z.infer<typeof TimelineQuery>): Promise<SQL> {
  const s = await scopeOf(c)
  const uid = s.uid
  const a = schema.assets
  const typeF = q.type ? eq(a.type, q.type) : undefined
  const live = and(eq(a.ownerId, uid), isNull(a.deletedAt), eq(a.isLocked, false))
  switch (q.view) {
    case 'favorites': return and(live, eq(a.isFavorite, true), typeF)!
    case 'archive': return and(live, eq(a.isArchived, true), typeF)!
    case 'trash': return and(eq(a.ownerId, uid), isNotNull(a.deletedAt), eq(a.isLocked, false), typeF)!
    case 'locked': {
      requireUnlocked(c)
      return and(eq(a.ownerId, uid), isNull(a.deletedAt), eq(a.isLocked, true), typeF)!
    }
    case 'album': {
      if (!q.albumId) notFound('Album')
      if (!(await albumRole(uid, q.albumId!))) notFound('Album')
      return and(isNull(a.deletedAt), eq(a.isLocked, false), typeF, exists(db.select({ x: sql`1` }).from(schema.albumAssets)
        .where(and(eq(schema.albumAssets.albumId, q.albumId!), eq(schema.albumAssets.assetId, a.id)))))!
    }
    default: return and(librarySql(s, q.who), typeF)!
  }
}

const Bucket = z.object({ month: z.string().openapi({ example: '2024-07' }), count: z.number() }).openapi('TimelineBucket')

timelineRoutes.openapi(createRoute({
  method: 'get', path: '/timeline/buckets', tags, security: secured, summary: 'Photo counts per month, newest first (drives the scrubber and lazy loading)',
  request: { query: TimelineQuery }, responses: { 200: json(z.array(Bucket)), ...errors },
}), async (c) => {
  const where = await filterFor(c, c.req.valid('query'))
  const month = sql<string>`to_char(${schema.assets.takenAt}, 'YYYY-MM')`
  const list = await db.select({ month, count: sql<number>`count(*)::int` }).from(schema.assets).where(where).groupBy(month).orderBy(desc(month))
  return c.json(list, 200)
})

export const TimelineAsset = z.object({
  id: z.string().uuid(),
  type: z.enum(['image', 'video']),
  status: z.enum(['processing', 'ready', 'failed']),
  width: z.number().nullable(),
  height: z.number().nullable(),
  takenAt: z.string(),
  durationMs: z.number().nullable(),
  isFavorite: z.boolean(),
  thumbhash: z.string().nullable(),
  deletedAt: z.string().nullable(),
  ownerId: z.string().uuid().optional().openapi({ description: 'Who owns this row (your Duo partner\'s items are read-only for you)' }),
  livePhotoVideoId: z.string().uuid().nullable().optional().openapi({ description: 'Live Photo: the id of the motion half; play it with /assets/{livePhotoVideoId}/video' }),
  editedAt: z.string().nullable().optional().openapi({ description: 'Set when the photo has edits; add it to the thumbnail URL to refresh caches' }),
  hasClip: z.boolean().optional().openapi({ description: 'Video: a preview clip for autoplay exists (/assets/{id}/clip). Live Photos: the motion half has one, ask for /assets/{livePhotoVideoId}/clip.' }),
}).openapi('TimelineAsset')

const a = schema.assets
/** Columns for TimelineAsset rows; map them with toTimeline(). */
export const timelineCols = {
  id: a.id, type: a.type, status: a.status, width: a.width, height: a.height, takenAt: a.takenAt, durationMs: a.durationMs,
  isFavorite: a.isFavorite, thumbhash: a.thumbhash, deletedAt: a.deletedAt, ownerId: a.ownerId, edits: a.edits, editedAt: a.editedAt,
  livePhotoVideoId: a.livePhotoVideoId, clipPath: a.clipPath,
  // A Live Photo plays its motion half's clip: say whether that one exists, so phones don't ask blind.
  liveClipPath: sql<string | null>`(select m.clip_path from assets m where m.id = ${a.livePhotoVideoId})`,
}
type TRow = { takenAt: string; deletedAt: Date | null; ownerId: string; isFavorite: boolean; width: number | null; height: number | null; edits: unknown; editedAt: Date | null; clipPath?: string | null; liveClipPath?: string | null }
/** Favorites are personal: someone else's heart never shows as yours. */
export function toTimeline<T extends TRow>(r: T, uid: string) {
  const { edits, clipPath, liveClipPath, ...rest } = r
  return {
    ...rest, hasClip: !!(clipPath || liveClipPath), ...editedSize(r.width, r.height, edits), isFavorite: r.ownerId === uid && r.isFavorite,
    takenAt: isoLocal(r.takenAt), deletedAt: r.deletedAt?.toISOString() ?? null, editedAt: r.editedAt?.toISOString() ?? null,
  }
}

timelineRoutes.openapi(createRoute({
  method: 'get', path: '/timeline/bucket', tags, security: secured, summary: 'All items in one month',
  request: { query: TimelineQuery.extend({ month: z.string().regex(/^\d{4}-\d{2}$/) }) },
  responses: { 200: json(z.array(TimelineAsset)), ...errors },
}), async (c) => {
  const q = c.req.valid('query')
  const where = await filterFor(c, q)
  const uid = c.get('user')!.id
  const list = await db.select(timelineCols).from(a).where(and(where, sql`to_char(${a.takenAt}, 'YYYY-MM') = ${q.month}`)).orderBy(desc(a.takenAt), desc(a.id))
  return c.json(list.map((r) => toTimeline(r, uid)), 200)
})
