import express, { type ErrorRequestHandler } from 'express'
import { healthRouter } from './routes/health.js'

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  console.error(err)
  res.status(500).json({ error: { code: 'internal_error', message: 'Internal Server Error' } })
}

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '1mb' }))

  app.use('/api/health', healthRouter)

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Not Found' } })
  })
  app.use(errorHandler)

  return app
}
