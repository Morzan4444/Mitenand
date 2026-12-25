import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { LOCKS } from './locks.js'

const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations')

/** In milliseconds, for connections that answer requests: somebody is waiting, and others need them too. */
export const REQUEST_TIMEOUTS = { lock_timeout: 5000, statement_timeout: 15_000 }

/** Without `timeouts`, jobs and migrations may take as long as they need. */
export function createDb(url: string, timeouts?: typeof REQUEST_TIMEOUTS) {
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, ...timeouts })
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message))
  return drizzle({ client: pool })
}

export type Db = ReturnType<typeof createDb>
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Applies the SQL files of `dir` in name order, each one once and in its own transaction. */
export async function runMigrations(db: Db, dir = MIGRATIONS_DIR): Promise<void> {
  const files = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort()
  const client = await db.$client.connect()
  try {
    // Held for the whole run so that instances starting at the same time wait for each other.
    await client.query('select pg_advisory_lock($1)', [LOCKS.migrations])
    await client.query(
      'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
    )
    const { rows } = await client.query<{ name: string }>('select name from schema_migrations')
    const applied = new Set(rows.map((row) => row.name))

    for (const file of files.filter((name) => !applied.has(name))) {
      const sql = await readFile(join(dir, file), 'utf8')
      try {
        await client.query('begin')
        await client.query(sql)
        await client.query('insert into schema_migrations (name) values ($1)', [file])
        await client.query('commit')
      } catch (cause) {
        // A failing rollback must not hide the original error.
        await client.query('rollback').catch(() => {})
        throw new Error(`Migration ${file} failed: ${(cause as Error).message}`, { cause })
      }
    }
  } finally {
    // Destroying the connection releases the lock, also when the connection is already broken.
    client.release(true)
  }
}
