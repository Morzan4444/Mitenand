import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { createDb, REQUEST_TIMEOUTS, runMigrations } from './db/client.js'
import { createBus } from './live/bus.js'
import { createMailer } from './mail/outbox.js'
import { startJobs } from './operations/jobs.js'
import { serveWebApp } from './web.js'

const config = loadConfig(process.env)
const db = createDb(config.DATABASE_URL)
await runMigrations(db)
const deps = { config, db, now: () => new Date(), mailer: createMailer(config) }
// Connections of their own, so that requests and jobs cannot take them away from each other.
const requestDb = createDb(config.DATABASE_URL, REQUEST_TIMEOUTS)
const bus = createBus(config.DATABASE_URL)
await bus.start()
const app = await buildApp({ ...deps, db: requestDb, bus })
await serveWebApp(app, config.WEB_DIR)

const stopJobs = startJobs(deps)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await Promise.all([app.close(), stopJobs(), bus.close()])
    await Promise.all([db.$client.end(), requestDb.$client.end()])
  })
}

await app.listen({ port: config.PORT, host: '0.0.0.0' })
