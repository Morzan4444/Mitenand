import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance, RouteOptions } from 'fastify'
import pg from 'pg'
import { buildApp } from '../src/app.js'
import { hashPassword } from '../src/auth/passwords.js'
import { createSession, publicUser, type User } from '../src/auth/sessions.js'
import { loadConfig, type Config } from '../src/config.js'
import { createDb, runMigrations, type Db, type Tx } from '../src/db/client.js'
import { households, users } from '../src/db/schema.js'
import { createBus } from '../src/live/bus.js'

/** An app with its own migrated database; call once per test file. */
export async function createTestApp(opts: { now?: Date; env?: Partial<Config> } = {}) {
  const adminUrl = process.env.DATABASE_URL
  if (!adminUrl) throw new Error('DATABASE_URL is not set; run the tests with ./dev npm test')

  const name = `test_${randomBytes(8).toString('hex')}`
  await runAsAdmin(adminUrl, `create database ${name}`)

  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  // Never the default: the jobs delete files there that this database knows nothing about.
  const UPLOAD_DIR = join(tmpdir(), name)
  // The clock usually stands still here, so that everything would happen within the same minute.
  const LIMIT_REQUESTS_PER_MINUTE = '0'
  const env = { DATABASE_URL: url.href, NODE_ENV: 'test', UPLOAD_DIR, LIMIT_REQUESTS_PER_MINUTE }
  const config = { ...loadConfig(env), ...opts.env }
  const db = createDb(config.DATABASE_URL)
  // Not started: only the tests of the live updates need its connection.
  const bus = createBus(config.DATABASE_URL)
  const cleanUp = async () => {
    await bus.close()
    if (!db.$client.ended) await db.$client.end()
    await runAsAdmin(adminUrl, `drop database ${name} with (force)`)
  }

  let current = opts.now
  const now = () => current ?? new Date()
  try {
    await runMigrations(db)
    const routes: RouteOptions[] = []
    const app = await buildApp({ config, db, now, bus }, (route) => routes.push(route))
    return {
      app,
      /** Every registered route, in Fastify's own notation. */
      routes,
      db,
      bus,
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
    .returning(publicUser)
  if (!user) throw new Error('user was not created')
  const token = await createSession(db, user.id, now())
  return { user: user satisfies User, headers: { authorization: `Bearer ${token}` } }
}

/**
 * A household with these people, created through the API. The first person is the admin, and all
 * of them joined today. The names must differ.
 */
export async function createHousehold<const Name extends string>(app: FastifyInstance, names: Name[]) {
  const post = async (url: string, headers: Record<string, string>, payload?: object) => {
    const res = await app.inject({ method: 'POST', url: `/api/v1${url}`, headers, ...(payload && { payload }) })
    if (res.statusCode >= 300) throw new Error(`POST ${url}: ${res.statusCode} ${res.body}`)
    return res.json()
  }
  const people = []
  for (const name of names) people.push({ name, ...(await createUser(app, name)) })
  const [admin, ...others] = people
  if (!admin) throw new Error('a household needs at least one person')

  const household = await post('/households', admin.headers, { name: 'WG Test' })
  const memberOf = (person: typeof admin, membershipId: string) =>
    [person.name, { membershipId, userId: person.user.id, headers: person.headers }] as const
  const members = [memberOf(admin, household.me.id)]
  if (others.length > 0) {
    const { code } = await post(`/households/${household.id}/invites`, admin.headers)
    for (const person of others) {
      members.push(memberOf(person, (await post(`/invites/${code}/accept`, person.headers)).me.id))
    }
  }
  return {
    householdId: household.id as string,
    members: Object.fromEntries(members) as Record<Name, (typeof members)[number][1]>,
  }
}

/**
 * Sends the requests one after the other while the household is locked, so that they wait in this
 * order, then runs `change` and lets them go on.
 */
export async function whileLocked<T>(
  db: Db,
  householdId: string,
  sends: (() => PromiseLike<T>)[],
  change?: (tx: Tx) => Promise<unknown>,
): Promise<T[]> {
  const pending: PromiseLike<T>[] = []
  await db.transaction(async (tx) => {
    await tx.select().from(households).where(eq(households.id, householdId)).for('update')
    for (const send of sends) {
      pending.push(send())
      const everybodyWaits = async () => {
        const { rows } = await db.execute(sql`
          select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)
        expect(rows).toHaveLength(pending.length)
      }
      // Usually a few milliseconds; the rest is for a busy machine.
      await vi.waitFor(everybodyWaits, { timeout: 10_000, interval: 10 })
    }
    await change?.(tx)
  })
  return Promise.all(pending)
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
