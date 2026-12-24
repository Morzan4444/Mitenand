import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { createDb, runMigrations } from './db/client.js'

const config = loadConfig(process.env)
const db = createDb(config.DATABASE_URL)
await runMigrations(db)
const app = await buildApp({ config, db, now: () => new Date() })

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close()
    await db.$client.end()
  })
}

await app.listen({ port: config.PORT, host: '0.0.0.0' })
