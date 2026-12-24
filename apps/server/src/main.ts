import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { createDb, runMigrations } from './db/client.js'
import { createMailer } from './mail/outbox.js'
import { startJobs } from './operations/jobs.js'
import { serveWebApp } from './web.js'

const config = loadConfig(process.env)
const db = createDb(config.DATABASE_URL)
await runMigrations(db)
const deps = { config, db, now: () => new Date(), mailer: createMailer(config) }
const app = await buildApp(deps)
await serveWebApp(app, config.WEB_DIR)

const stopJobs = startJobs(deps)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await Promise.all([app.close(), stopJobs()])
    await db.$client.end()
  })
}

await app.listen({ port: config.PORT, host: '0.0.0.0' })
