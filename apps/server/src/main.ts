import { setTimeout } from 'node:timers/promises'
import { buildApp } from './app.js'
import { deleteExpired } from './auth/service.js'
import { loadConfig } from './config.js'
import { createDb, runMigrations } from './db/client.js'
import { loggable } from './errors.js'
import { createMailer, sendPendingMails } from './mail/outbox.js'
import { serveWebApp } from './web.js'

const config = loadConfig(process.env)
const db = createDb(config.DATABASE_URL)
await runMigrations(db)
const deps = { config, db, now: () => new Date(), mailer: createMailer(config) }
const app = await buildApp(deps)
await serveWebApp(app, config.WEB_DIR)

// Until Task 7 adds the job runner. The next run is scheduled only after the previous one.
const stopping = new AbortController()
async function repeat(everyMs: number, job: () => Promise<unknown>): Promise<void> {
  while (!stopping.signal.aborted) {
    await job().catch((error: unknown) => app.log.error(loggable(error)))
    await setTimeout(everyMs, undefined, { signal: stopping.signal }).catch(() => {})
  }
}
const jobs = [
  repeat(5_000, () => sendPendingMails(deps, stopping.signal)),
  repeat(60 * 60_000, () => deleteExpired(deps)),
]

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    stopping.abort()
    await app.close()
    await Promise.all(jobs)
    await db.$client.end()
  })
}

await app.listen({ port: config.PORT, host: '0.0.0.0' })
