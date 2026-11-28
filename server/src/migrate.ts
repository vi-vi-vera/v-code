import { existsSync } from 'node:fs'
import { loadEnv } from './config/env.js'
import { runMigrations } from './db/migrate.js'

if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

await runMigrations(loadEnv().DATABASE_URL)
console.log('migrations applied')
