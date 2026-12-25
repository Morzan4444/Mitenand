import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runMigrations } from '../src/db/client.js'
import { createTestApp } from './helpers.js'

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

test('0016 behält die Anfragen, die es schon gibt', async () => {
  const own = await databaseBefore('0016')
  await own.db.$client.query(`
    with household as (insert into households (name, last_activity_at) values ('WG', now()) returning id)
    insert into recurring_requests (household_id, id, content_hash) select id, gen_random_uuid(), 'x' from household`)
  await runMigrations(own.db)
  const { rows } = await own.db.$client.query('select content_hash, created_at from recurring_requests')
  expect(rows).toEqual([{ content_hash: 'x', created_at: expect.any(Date) }])
})
