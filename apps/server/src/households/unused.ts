import { and, eq, exists, gte, isNull, notExists, or, type SQL } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import type { AppDeps } from '../app.js'
import type { Db, Tx } from '../db/client.js'
import { entries, households, memberships, receipts, recurringExpenses, shoppingItems, tasks } from '../db/schema.js'
import { loggable } from '../errors.js'
import { deleteHousehold } from '../operations/inactivity.js'
import { memberStatus } from './access.js'
import { todayIn } from './dates.js'
import { DAY } from '../units.js'

type Deps = Pick<AppDeps, 'db' | 'now'>

/**
 * Deletes a household that everybody has left and in which nothing was ever booked or put on a list.
 * There is nothing to settle or to look up, and otherwise it would take up a place on the server for
 * a year.
 */
export async function deleteIfUnused({ db, now }: Deps, householdId: string): Promise<void> {
  await db.transaction(async (tx) => {
    // Everybody who joins or books something holds this lock too.
    const [locked] = await tx
      .select({ timezone: households.timezone })
      .from(households)
      .where(eq(households.id, householdId))
      .for('update')
    if (!locked) return
    const today = todayIn(locked.timezone, now())
    const people = await tx.select().from(memberships).where(eq(memberships.householdId, householdId))
    if (people.some((person) => memberStatus(person, today) === 'active')) return
    const [empty] = await tx
      .select({ id: households.id })
      .from(households)
      .where(and(eq(households.id, householdId), hasNoContent(tx)))
    if (empty) await deleteHousehold(tx, householdId)
  })
}

/** The exit itself is already saved and must not fail because of this. The daily job tries again. */
export async function deleteAfterExit(deps: Deps, householdId: string, log: FastifyBaseLogger): Promise<void> {
  await deleteIfUnused(deps, householdId).catch((error: unknown) => log.error(loggable(error)))
}

/** For exits that took effect in the meantime. Runs once a day; may be repeated and run in parallel. */
export async function deleteUnusedHouseholds(deps: Deps, signal?: AbortSignal): Promise<void> {
  const { db, now } = deps
  // Whether the last day is over depends on the time zone, which is looked at under the lock.
  const tomorrow = todayIn('UTC', new Date(now().getTime() + DAY))
  const staying = db
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.householdId, households.id),
        or(isNull(memberships.leftOn), gte(memberships.leftOn, tomorrow)),
      ),
    )
  const candidates = await db
    .select({ id: households.id })
    .from(households)
    .where(and(notExists(staying), hasNoContent(db)))
  for (const { id } of candidates) {
    if (signal?.aborted) return
    try {
      await deleteIfUnused(deps, id)
    } catch (error) {
      console.error(`Deleting the unused household ${id} failed:`, loggable(error))
    }
  }
}

/**
 * Deleted entries count as well: their history belongs to the household. Removed shopping items count
 * until they are purged.
 */
const hasNoContent = (db: Db | Tx): SQL | undefined =>
  and(
    ...[entries, recurringExpenses, receipts, shoppingItems, tasks].map((table) =>
      notExists(db.select({ id: table.id }).from(table).where(eq(table.householdId, households.id))),
    ),
  )
