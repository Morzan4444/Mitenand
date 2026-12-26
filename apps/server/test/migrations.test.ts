import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runMigrations } from '../src/db/client.js'
import { DAY } from '../src/units.js'
import { createHousehold, createTestApp } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>
let dir: string

beforeAll(async () => {
  t = await createTestApp()
})
afterAll(async () => {
  await t?.close()
})
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'migrations-'))
  await t.db.$client.query('drop table if exists log, schema_migrations')
})
afterEach(async () => {
  await rm(dir, { recursive: true })
})

const migration = (name: string, sql: string) => writeFile(join(dir, name), sql)
const logged = async () => (await t.db.$client.query('select n from log order by n')).rows.map((r) => r.n)

test('führt SQL-Dateien in Namensreihenfolge genau einmal aus', async () => {
  await migration('0002_second.sql', 'insert into log values (2);')
  await migration('0001_first.sql', 'create table log (n int); insert into log values (1);')
  await runMigrations(t.db, dir)
  await runMigrations(t.db, dir)
  expect(await logged()).toEqual([1, 2])
})

test('gleichzeitige Starts führen nichts doppelt aus', async () => {
  await migration('0001_first.sql', 'create table log (n int); select pg_sleep(0.2); insert into log values (1);')
  await Promise.all([runMigrations(t.db, dir), runMigrations(t.db, dir), runMigrations(t.db, dir)])
  expect(await logged()).toEqual([1])
})

test('eine fehlerhafte Datei wird ganz zurückgerollt und nicht vermerkt', async () => {
  await migration('0001_first.sql', 'create table log (n int);')
  await migration('0002_broken.sql', 'insert into log values (2); select nope;')
  await expect(runMigrations(t.db, dir)).rejects.toThrow(/0002_broken\.sql/)
  expect(await logged()).toEqual([])

  await migration('0002_broken.sql', 'insert into log values (2);')
  await runMigrations(t.db, dir)
  expect(await logged()).toEqual([2])
})

/** A database as it was before this migration. */
async function databaseBefore(name: string) {
  const own = await createTestApp()
  onTestFinished(() => own.close())
  const source = join(import.meta.dirname, '../src/db/migrations')
  const files = (await readdir(source)).filter((file) => file < name)
  for (const file of files) await cp(join(source, file), join(dir, file))
  await own.db.$client.query('drop schema public cascade; create schema public')
  await runMigrations(own.db, dir)
  return own
}

test('0010 zählt die Fotos, die es schon gibt', async () => {
  const own = await databaseBefore('0010')
  const client = await own.db.$client.connect()
  // Only the photos matter here, so nothing checks for their entries.
  await client.query(`
    set session_replication_role = replica;
    insert into receipts (id, household_id, entry_id, file_id, bytes, created_by, created_at)
    select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), bytes, gen_random_uuid(), now()
    from unnest(array[100, 23, 2000000000, 2000000000]) as bytes`)
  client.release(true)
  await runMigrations(own.db)
  const { rows } = await own.db.$client.query('select receipt_bytes from storage_usage')
  expect(rows).toEqual([{ receipt_bytes: '4000000123' }])
})

test('die Listen von 0014 bis 0016 ändern nichts an Buchungen, Vorlagen und Salden', async () => {
  const own = await databaseBefore('0014')
  const { householdId, members } = await createHousehold(own.app, ['Anna', 'Ben', 'Caro'])
  const [anna, ben, caro] = [members.Anna, members.Ben, members.Caro].map(({ membershipId }) => membershipId)
  const request = async (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) => {
    const url = `/api/v1/households/${householdId}${path}`
    const res = await own.app.inject({ method, url, headers: members.Anna.headers, ...(payload && { payload }) })
    expect([path, res.statusCode]).toEqual([path, expect.toSatisfy((status: number) => status < 300)])
    return res.body
  }
  const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10)
  await own.db.$client.query('update memberships set joined_on = $1', [day(-30)])
  const splits = [
    { mode: 'equal', memberIds: [anna, ben, caro] },
    { mode: 'weights', weights: [{ memberId: anna, weight: 2 }, { memberId: caro, weight: 5 }] },
    { mode: 'exact', shares: [{ memberId: ben, amount: 1 }, { memberId: caro, amount: 1000 }] },
  ]
  for (const split of splits) {
    const content = { date: day(-10), description: 'Einkauf', amount: 1001, payerId: anna, split }
    await request('POST', '/expenses', { id: randomUUID(), ...content })
  }
  await request('POST', '/payments', { id: randomUUID(), date: day(-9), amount: 333, payerId: ben, toId: anna })
  // Without the API: the present code already needs what 0016 adds.
  await own.db.$client.query(
    `with template as (
      insert into recurring_expenses (id, household_id, description, amount, payer_id, split, rhythm, start_on, created_by)
      values (gen_random_uuid(), $1, 'Miete', 90000, $2, '{"mode":"equal","memberIds":"all"}', '{"unit":"month","interval":1}', $3, $2)
      returning household_id, id)
    insert into recurring_requests (household_id, id, content_hash) select household_id, id, 'x' from template`,
    [householdId, anna, day(5)],
  )
  await request('PUT', `/members/${caro}/exit`, { leftOn: day(-5) })

  const tables = ['entries', 'entry_shares', 'entry_history', 'recurring_expenses', 'memberships', 'users']
  const read = async () => [
    await request('GET', '/balances'),
    await request('GET', '/entries'),
    await request('GET', `/members/${caro}/settlement`),
    ...(await Promise.all(
      tables.map(async (table) => (await own.db.$client.query(`select t::text as row from ${table} t order by 1`)).rows),
    )),
  ]
  const before = await read()
  const { balances } = JSON.parse(before[0] as string) as { balances: { memberId: string; balance: number }[] }
  expect(balances.find(({ memberId }) => memberId === caro)?.balance).toBeLessThan(-2000)
  await runMigrations(own.db)
  expect(await read()).toEqual(before)
})

test('0016 behält die Anfragen, die es schon gibt', async () => {
  const own = await databaseBefore('0016')
  await own.db.$client.query(`
    with household as (insert into households (name, last_activity_at) values ('WG', now()) returning id)
    insert into recurring_requests (household_id, id, content_hash) select id, gen_random_uuid(), 'x' from household`)
  await runMigrations(own.db)
  const { rows } = await own.db.$client.query('select content_hash, created_at from recurring_requests')
  expect(rows).toEqual([{ content_hash: 'x', created_at: expect.any(Date) }])
})
