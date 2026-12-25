import { eq, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { throttles } from '../db/schema.js'
import { AppError } from '../errors.js'

interface Limit {
  max: number
  windowMs: number
}

type Runner = { execute: (query: SQL) => PromiseLike<{ rowCount: number | null }> }

/** Counts an attempt, or throws 429 when `max` attempts already happened within the window. */
export async function throttle(db: Runner, key: string, limit: Limit, now: Date): Promise<void> {
  if (!(await countAttempt(db, key, limit, now))) throw tooManyAttempts()
}

export const tooManyAttempts = () =>
  new AppError(429, 'TOO_MANY_REQUESTS', 'Zu viele Versuche. Bitte später erneut versuchen.')

/** Counts an attempt, or returns false when `max` attempts already happened within the window. */
export async function countAttempt(db: Runner, key: string, { max, windowMs }: Limit, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - windowMs)
  const expiresAt = new Date(now.getTime() + windowMs)
  // One statement, so that parallel attempts cannot overtake the check. Rejected attempts are not
  // counted: the wait does not grow, and a row never holds more than `max` entries.
  const { rowCount } = await db.execute(sql`
    insert into throttles as t (key, attempts, expires_at)
    values (${key}, array[${now}::timestamptz], ${expiresAt})
    on conflict (key) do update
    set attempts = array(select a from unnest(t.attempts) a where a > ${since}) || excluded.attempts,
        expires_at = excluded.expires_at
    where (select count(*) from unnest(t.attempts) a where a > ${since}) < ${max}`)
  return !!rowCount
}

/** Takes back an attempt that turned out to be a legitimate one. */
export async function forgetAttempt(db: Runner, key: string): Promise<void> {
  await db.execute(sql`
    update throttles set attempts = attempts[:cardinality(attempts) - 1]
    where key = ${key} and cardinality(attempts) > 0`)
}

export async function resetThrottle(db: Pick<Db, 'delete'>, key: string): Promise<void> {
  await db.delete(throttles).where(eq(throttles.key, key))
}

/** All counters whose key starts like this. */
export async function resetThrottles(db: Pick<Db, 'delete'>, prefix: string): Promise<void> {
  await db.delete(throttles).where(sql`starts_with(${throttles.key}, ${prefix})`)
}

const asIPv4 = (ip: string) => /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]

/** An IPv6 customer usually has a whole /64 network, so its addresses count together. */
export function ipKey(ip: string): string {
  const v4 = asIPv4(ip)
  if (v4) return v4
  const [head = '', tail] = ip.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length
  return [...left, ...Array<string>(zeros).fill('0'), ...right].slice(0, 4).join(':')
}

/**
 * The networks behind an address, for limits that must not be avoided by changing it. A home
 * connection with IPv6 often has a /56. A /48 can be a company, but also many customers of one
 * provider, and may therefore do `siteShare` times as much.
 */
export function networksOf(ip: string, siteShare: number): { key: string; share: number }[] {
  const key = ipKey(ip)
  if (asIPv4(ip)) return [{ key, share: 1 }]
  const [a, b, c, d] = key.split(':')
  const site = `${a}:${b}:${c}`
  return [
    { key: `${site}:${Number.parseInt(d!, 16) >> 8}/56`, share: 1 },
    { key: `${site}/48`, share: siteShare },
  ]
}
