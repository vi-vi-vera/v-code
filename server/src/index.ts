import { existsSync } from 'node:fs'
import { createApp } from './app.js'
import { loadEnv } from './config/env.js'

if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

const env = loadEnv()

createApp().listen(env.PORT, () => {
  console.log(`server listening on http://localhost:${env.PORT}`)
})
