import { existsSync } from 'node:fs'
import { createApp } from './app.js'
import { loadEnv } from './config/env.js'
import { createDb } from './db/client.js'

if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

const env = loadEnv()
const { db } = createDb(env.DATABASE_URL)

createApp({ db }).listen(env.PORT, () => {
  console.log(`server listening on http://localhost:${env.PORT}`)
})
