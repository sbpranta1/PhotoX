import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import type { SQL } from 'drizzle-orm'
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { migrate as migratePostgres } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { config } from '../config'
import * as schema from './schema'

export type DB = PostgresJsDatabase<typeof schema>
export let db: DB
export let dbKind: 'postgres' | 'pglite' = 'postgres'
let closeFn: () => Promise<void> = async () => {}

const migrationsFolder = join(import.meta.dir, '../../drizzle')

export async function initDb() {
  if (config.databaseUrl) {
    const client = postgres(config.databaseUrl, { max: 10, onnotice: () => {} })
    db = drizzlePostgres(client, { schema })
    await migratePostgres(db, { migrationsFolder })
    closeFn = () => client.end()
  } else {
    // Development fallback: embedded Postgres (WASM). Not for production use.
    const { PGlite } = await import('@electric-sql/pglite')
    const { drizzle } = await import('drizzle-orm/pglite')
    const { migrate } = await import('drizzle-orm/pglite/migrator')
    const dir = join(config.dataDir, 'pglite')
    mkdirSync(dir, { recursive: true })
    const client = new PGlite(dir)
    const pdb = drizzle(client, { schema })
    await migrate(pdb, { migrationsFolder })
    db = pdb as unknown as DB
    dbKind = 'pglite'
    closeFn = () => client.close()
  }
}

export const closeDb = () => closeFn()

/** Run raw SQL and return rows regardless of driver (postgres-js returns an array, PGlite returns {rows}). */
export async function rows<T = Record<string, unknown>>(query: SQL): Promise<T[]> {
  const r: any = await db.execute(query)
  return (Array.isArray(r) ? r : r.rows) as T[]
}

export { schema }
