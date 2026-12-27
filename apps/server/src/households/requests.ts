import { and, asc, eq, inArray, notExists } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import type { recurringExpenses, recurringRequests, taskRequests, tasks } from '../db/schema.js'
import { currentHousehold } from './access.js'

/** With what was deleted, a household keeps at most this many times the limit of what may exist. */
export const STORED_PER_PLACE = 10

/**
 * Makes room for one more request, by giving up the oldest ones if there are too many. Those whose
 * task or template still exists always stay: a repeated one must find it. Runs inside of
 * withHousehold and needs the lock on the household. A `limit` of 0 is switched off.
 */
export async function dropOldRequests(
  tx: Tx,
  requests: typeof taskRequests | typeof recurringRequests,
  created: typeof tasks | typeof recurringExpenses,
  limit: number,
): Promise<void> {
  if (limit === 0) return
  const ofHousehold = eq(requests.householdId, currentHousehold)
  const excess = (await tx.$count(requests, ofHousehold)) + 1 - STORED_PER_PLACE * limit
  if (excess <= 0) return
  const existing = tx
    .select({ id: created.id })
    .from(created)
    .where(and(eq(created.householdId, requests.householdId), eq(created.id, requests.id)))
  const oldest = tx
    .select({ id: requests.id })
    .from(requests)
    .where(and(ofHousehold, notExists(existing)))
    .orderBy(asc(requests.createdAt), asc(requests.id))
    .limit(excess)
  await tx.delete(requests).where(and(ofHousehold, inArray(requests.id, oldest)))
}
