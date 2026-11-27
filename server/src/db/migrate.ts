import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createDb } from './client.js'

export async function runMigrations(url: string) {
  const { db, pool } = createDb(url)
  try {
    await migrate(db, { migrationsFolder: 'drizzle' })
  } finally {
    await pool.end()
  }
}
