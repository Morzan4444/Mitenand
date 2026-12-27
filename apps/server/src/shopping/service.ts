import { and, asc, count, eq, inArray, isNotNull, isNull, lte, sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { memberships, shoppingItems, users } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import { currentHousehold, type Membership } from '../households/access.js'
import { STORED_PER_PLACE } from '../households/requests.js'
import { lockForWriting } from '../ledger/rules.js'
import { announce } from '../live/bus.js'
import { DAY } from '../units.js'

/**
 * How long a removed item stays as a mark. Devices hand in changes up to 30 days late, and a repeated
 * request must not bring the item back.
 */
const KEEP_REMOVED = 60 * DAY

/** A job for all households; may be repeated and run in parallel. */
export async function purgeRemovedItems({ db, now }: Pick<AppDeps, 'db' | 'now'>): Promise<void> {
  await db.delete(shoppingItems).where(lte(shoppingItems.removedAt, new Date(now().getTime() - KEEP_REMOVED)))
}

// Everything below runs inside of withHousehold.

export interface NewItem {
  id: string
  name: string
  quantity: string | null
}
export interface ItemChanges {
  name?: string | undefined
  quantity?: string | null | undefined
  checked?: boolean | undefined
}

/** Open items in the order in which they were added, then checked ones, the latest first. */
export const listItems = (tx: Tx) =>
  selectItems(tx).orderBy(
    // Null, and therefore the same, for all open ones.
    sql`${shoppingItems.checkedAt} desc nulls first`,
    asc(shoppingItems.createdAt),
    asc(shoppingItems.id),
  )

/**
 * Repeating the call with the same id changes nothing and returns the item in its present state, or
 * null if it was removed since. A `limit` of 0 is switched off.
 */
export async function addItem(tx: Tx, me: Membership, { id, name, quantity }: NewItem, limit: number, now: Date) {
  const household = await lockForWriting(tx, me.id, now)
  const [known] = await tx.select({ id: shoppingItems.id }).from(shoppingItems).where(isItem(id))
  if (known) return { item: (await findItem(tx, id)) ?? null, created: false }

  if (limit > 0) await makeRoom(tx, limit)
  await tx.insert(shoppingItems).values({ id, householdId: household.id, name, quantity, addedBy: me.id, createdAt: now })
  await announce(tx, 'shopping')
  return { item: await getItem(tx, id), created: true }
}

/** Only touches the fields in `changes`. Whoever checked an item first stays the one who did. */
export async function changeItem(tx: Tx, me: Membership, id: string, changes: ItemChanges, now: Date) {
  await lockForWriting(tx, me.id, now)
  const item = await getItem(tx, id)
  const { checked, name = item.name, quantity = item.quantity } = changes
  const isToggled = checked !== undefined && checked !== (item.checkedAt !== null)
  // Everybody loads the list again after a change, so nothing is announced that is none.
  if (!isToggled && name === item.name && quantity === item.quantity) return item
  const check = checked ? { checkedAt: now, checkedBy: me.id } : { checkedAt: null, checkedBy: null }
  await tx.update(shoppingItems).set({ name, quantity, ...(isToggled && check) }).where(isItem(id))
  await announce(tx, 'shopping')
  return getItem(tx, id)
}

/** Passes over those that are unknown or already removed. */
export async function removeItems(tx: Tx, me: Membership, ids: string[], now: Date): Promise<void> {
  await lockForWriting(tx, me.id, now)
  const { rowCount } = await tx
    .update(shoppingItems)
    .set({ removedAt: now })
    .where(and(isListed, inArray(shoppingItems.id, ids)))
  if (rowCount) await announce(tx, 'shopping')
}

/** For one more item. Gives up the oldest marks of removed ones if there are too many. */
async function makeRoom(tx: Tx, limit: number): Promise<void> {
  const { householdId, id, removedAt } = shoppingItems
  const [found] = await tx
    .select({ stored: count(), removed: count(removedAt) })
    .from(shoppingItems)
    .where(eq(householdId, currentHousehold))
  const { stored, removed } = found!
  if (stored - removed >= limit) {
    throw new AppError(409, 'LIST_FULL', 'Die Liste ist voll. Entferne zuerst abgehakte Einträge.')
  }
  const excess = stored + 1 - STORED_PER_PLACE * limit
  if (excess <= 0) return
  const oldest = tx
    .select({ id })
    .from(shoppingItems)
    .where(and(eq(householdId, currentHousehold), isNotNull(removedAt)))
    .orderBy(asc(removedAt), asc(id))
    .limit(excess)
  await tx.delete(shoppingItems).where(and(eq(householdId, currentHousehold), inArray(id, oldest)))
}

const isItem = (id: string) => and(eq(shoppingItems.householdId, currentHousehold), eq(shoppingItems.id, id))
const isListed = and(eq(shoppingItems.householdId, currentHousehold), isNull(shoppingItems.removedAt))

async function findItem(tx: Tx, id: string) {
  const [item] = await selectItems(tx, eq(shoppingItems.id, id))
  return item
}

async function getItem(tx: Tx, id: string) {
  const item = await findItem(tx, id)
  if (!item) throw notFound()
  return item
}

const adder = alias(memberships, 'adder')
const adderUser = alias(users, 'adder_user')
const checker = alias(memberships, 'checker')
const checkerUser = alias(users, 'checker_user')

/** Without the removed ones. */
function selectItems(tx: Tx, condition?: SQL) {
  const { id, householdId, name, quantity, addedBy, createdAt, checkedAt, checkedBy } = shoppingItems
  return tx
    .select({ id, name, quantity, addedBy, addedByName: adderUser.name, createdAt, checkedAt, checkedByName: checkerUser.name })
    .from(shoppingItems)
    .innerJoin(adder, and(eq(adder.householdId, householdId), eq(adder.id, addedBy)))
    .innerJoin(adderUser, eq(adderUser.id, adder.userId))
    .leftJoin(checker, and(eq(checker.householdId, householdId), eq(checker.id, checkedBy)))
    .leftJoin(checkerUser, eq(checkerUser.id, checker.userId))
    .where(and(isListed, condition))
}
