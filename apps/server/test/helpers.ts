import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { buildApp } from '../src/app.js'
import { loadConfig, type Config } from '../src/config.js'
import { createDb, runMigrations } from '../src/db/client.js'

/** An app with its own migrated database; call once per test file. */
export async function createTestApp(opts: { now?: Date; env?: Partial<Config> } = {}) {
  const adminUrl = process.env.DATABASE_URL
  if (!adminUrl) throw new Error('DATABASE_URL is not set; run the tests with ./dev npm test')

  const name = `test_${randomBytes(8).toString('hex')}`
  await runAsAdmin(adminUrl, `create database ${name}`)

  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  const config = { ...loadConfig({ DATABASE_URL: url.href, NODE_ENV: 'test' }), ...opts.env }
  const db = createDb(config.DATABASE_URL)
  await runMigrations(db)

  let now = opts.now
  const app = await buildApp({ config, db, now: () => now ?? new Date() })

  return {
    app,
    db,
    setNow(date: Date) {
      now = date
    },
    async close() {
      await app.close()
      if (!db.$client.ended) await db.$client.end()
      await runAsAdmin(adminUrl, `drop database ${name} with (force)`)
    },
  }
}

async function runAsAdmin(url: string, statement: string) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await client.query(statement)
  } finally {
    await client.end()
  }
}
