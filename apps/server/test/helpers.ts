import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import { buildApp } from '../src/app.js'
import { hashPassword } from '../src/auth/passwords.js'
import { createSession, type User } from '../src/auth/sessions.js'
import { loadConfig, type Config } from '../src/config.js'
import { createDb, runMigrations } from '../src/db/client.js'
import { users } from '../src/db/schema.js'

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
  const cleanUp = async () => {
    if (!db.$client.ended) await db.$client.end()
    await runAsAdmin(adminUrl, `drop database ${name} with (force)`)
  }

  let current = opts.now
  const now = () => current ?? new Date()
  try {
    await runMigrations(db)
    const app = await buildApp({ config, db, now })
    return {
      app,
      db,
      config,
      now,
      setNow(date: Date) {
        current = date
      },
      async close() {
        await app.close()
        await cleanUp()
      },
    }
  } catch (error) {
    await cleanUp()
    throw error
  }
}

export const TEST_PASSWORD = 'richtig-langes-passwort'
let testPasswordHash: Promise<string> | undefined

/** A verified, signed-in user. Skips the registration routes and hashes only once per test file. */
export async function createUser(app: FastifyInstance, name: string) {
  const { db, now } = app.deps
  testPasswordHash ??= hashPassword(TEST_PASSWORD)
  const [user] = await db
    .insert(users)
    .values({
      email: `user-${randomBytes(8).toString('hex')}@example.com`,
      name,
      passwordHash: await testPasswordHash,
      emailVerifiedAt: now(),
    })
    .returning({ id: users.id, email: users.email, name: users.name })
  if (!user) throw new Error('user was not created')
  const token = await createSession(db, user.id, now())
  return { user: user satisfies User, headers: { authorization: `Bearer ${token}` } }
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
