import { rm, stat } from 'node:fs/promises'
import { sql } from 'drizzle-orm'
import { rows } from '../db'
import { absPath, getLocation } from './storage'

/**
 * Identical files are stored once. Several asset rows (two people in a Duo, or anyone who uploads the
 * same file) can point at the same original, thumbnail, preview and video rendition. A file is only
 * removed from disk when no row references it any more.
 */
export async function pathInUse(locationId: string, rel: string): Promise<boolean> {
  const r = await rows(sql`select 1 from assets where storage_location_id = ${locationId} and (
    original_path = ${rel} or thumb_path = ${rel} or preview_path = ${rel} or encoded_video_path = ${rel} or clip_path = ${rel}
    or edited_thumb_path = ${rel} or edited_preview_path = ${rel}) limit 1`)
  return r.length > 0
}

/** Delete the given files unless another row still uses them. Call after the referencing rows changed. Returns bytes freed. */
export async function releaseFiles(locationId: string, rels: (string | null | undefined)[]): Promise<number> {
  let freed = 0
  const loc = await getLocation(locationId)
  for (const rel of new Set(rels.filter(Boolean) as string[])) {
    if (await pathInUse(locationId, rel)) continue
    const abs = absPath(loc, rel)
    freed += (await stat(abs).catch(() => null))?.size ?? 0
    await rm(abs, { force: true })
  }
  return freed
}

export const assetFiles = (a: { originalPath: string; thumbPath: string | null; previewPath: string | null; encodedVideoPath: string | null; editedThumbPath?: string | null; editedPreviewPath?: string | null; clipPath?: string | null }) =>
  [a.originalPath, a.thumbPath, a.previewPath, a.encodedVideoPath, a.editedThumbPath, a.editedPreviewPath, a.clipPath].filter(Boolean) as string[]
