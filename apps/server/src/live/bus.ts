import { sql } from 'drizzle-orm'
import pg from 'pg'
import type { Tx } from '../db/client.js'
import { loggable } from '../errors.js'
import { currentHousehold } from '../households/access.js'
import { SECOND } from '../units.js'

/** What has changed in a household. Never more than this: whoever is told loads the rest as usual. */
export type Topic = 'shopping' | 'tasks'
/** `all` after an interruption, when messages may have been lost. */
export type Change = Topic | 'all'

export interface Bus {
  /** Returns the function that ends the subscription. */
  subscribe: (householdId: string, listener: (change: Change) => void) => () => void
  /** Resolves after the first attempt to connect. If it fails, further ones follow by themselves. */
  start: () => Promise<void>
  close: () => Promise<void>
}

/** Tests shorten these. */
export const busTimes = {
  /** Doubles with every attempt that fails. */
  firstRetry: SECOND,
  maxRetry: 30 * SECOND,
}

const CHANNEL = 'household_changed'

/**
 * Tells everybody who has the household open, on all servers, once the transaction is committed.
 * Call it inside of withHousehold, whenever something was written.
 */
export async function announce(tx: Tx, topic: Topic): Promise<void> {
  await tx.execute(sql`select pg_notify(${CHANNEL}, ${currentHousehold} || ':' || ${topic}::text)`)
}

/** Listens on a connection of its own: one from a pool would be closed or handed to somebody else. */
export function createBus(databaseUrl: string): Bus {
  const listeners = new Map<string, Set<(change: Change) => void>>()
  /** The connection in use. One that is no longer in use has nothing to say any more. */
  let current: pg.Client | undefined
  let retry: NodeJS.Timeout | undefined
  let failures = 0

  const connect = async () => {
    const client = new pg.Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 5 * SECOND,
      query_timeout: 5 * SECOND,
      // Nothing is ever sent, so a connection that broke silently would go unnoticed.
      keepAlive: true,
      keepAliveInitialDelayMillis: 30 * SECOND,
    })
    current = client
    const giveUp = (error?: unknown) => {
      if (current !== client) return
      current = undefined
      console.error('Connection for live updates failed:', loggable(error))
      client.end().catch(() => {})
      retry = setTimeout(connect, Math.min(busTimes.firstRetry * 2 ** failures, busTimes.maxRetry))
      failures++
    }
    client.on('error', giveUp)
    client.on('end', () => giveUp(new Error('Connection closed')))
    client.on('notification', ({ payload = '' }) => {
      const [householdId = '', topic] = payload.split(':')
      listeners.get(householdId)?.forEach((listener) => listener(topic as Topic))
    })
    try {
      await client.connect()
      await client.query(`listen ${CHANNEL}`)
    } catch (error) {
      return giveUp(error)
    }
    failures = 0
    for (const ofHousehold of listeners.values()) ofHousehold.forEach((listener) => listener('all'))
  }

  return {
    subscribe(householdId, listener) {
      const ofHousehold = listeners.get(householdId) ?? new Set()
      listeners.set(householdId, ofHousehold.add(listener))
      return () => {
        ofHousehold.delete(listener)
        // Somebody may have subscribed anew since, after the set was given up.
        if (ofHousehold.size === 0 && listeners.get(householdId) === ofHousehold) listeners.delete(householdId)
      }
    },
    start: connect,
    async close() {
      const client = current
      current = undefined
      clearTimeout(retry)
      await client?.end()
    },
  }
}
