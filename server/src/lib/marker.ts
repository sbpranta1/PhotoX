import { eq } from 'drizzle-orm'
import { db, schema } from '../db'

/** Kept in the settings table: which vault this database belongs to, how far the v0.5 upgrade got, and whether Live Photos were paired. */
export type VaultMarker = { id: string; secretsUpgraded: boolean; filesEncrypted: boolean; livePhotosPaired?: boolean; imageMetaRefreshed?: boolean }
const MARKER_KEY = '_vault'

export async function readMarker(): Promise<VaultMarker | null> {
  const [row] = await db.select().from(schema.settings).where(eq(schema.settings.key, MARKER_KEY)).limit(1)
  return (row?.value as VaultMarker) ?? null
}
export async function writeMarker(m: VaultMarker) {
  await db.insert(schema.settings).values({ key: MARKER_KEY, value: m })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value: m, updatedAt: new Date() } })
}
