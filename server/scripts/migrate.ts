import { existsSync } from 'node:fs'
import { loadEnv } from '../src/config/env.js'
import { runMigrations } from '../src/db/migrate.js'

if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

await runMigrations(loadEnv().DATABASE_URL)
console.log('migrations applied')
