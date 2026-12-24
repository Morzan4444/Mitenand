import { eq, sql } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { throttles } from '../db/schema.js'
import { AppError } from '../errors.js'

interface Limit {
  max: number
  windowMs: number
}

/** Counts an attempt, or throws 429 when `max` attempts already happened within the window. */
export async function throttle(db: Db, key: string, { max, windowMs }: Limit, now: Date): Promise<void> {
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
  if (!rowCount) {
    throw new AppError(429, 'TOO_MANY_REQUESTS', 'Zu viele Versuche. Bitte später erneut versuchen.')
  }
}

export async function resetThrottle(db: Pick<Db, 'delete'>, key: string): Promise<void> {
  await db.delete(throttles).where(eq(throttles.key, key))
}

/** An IPv6 customer usually has a whole /64 network, so its addresses count together. */
export function ipKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  if (v4) return v4
  const [head = '', tail] = ip.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length
  return [...left, ...Array<string>(zeros).fill('0'), ...right].slice(0, 4).join(':')
}
