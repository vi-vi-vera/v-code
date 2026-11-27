import { runMigrations } from '../src/db/migrate.js'

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://vcode:vcode@localhost:5433/vcode_test'

export default async function setup() {
  await runMigrations(TEST_DATABASE_URL)
}
