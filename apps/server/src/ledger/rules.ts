import type { Split } from '@wg-app/money'
import { and, count, eq, inArray, sql } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { entries, households, memberships, type EntryContent } from '../db/schema.js'
import { AppError } from '../errors.js'
import { currentHousehold, isMemberOn, lockHousehold, type Household, type Membership } from '../households/access.js'
import type { EntryRow } from './views.js'

// Everything here runs inside of withHousehold.

/**
 * How many more entries fit. The limit is for valid ones and stops new expenses. Deleted ones and what
 * the history keeps of every change take up space too, so there is a second one: with them, expenses
 * end at twice the limit. What settles a debt, and changes, only end at three times the limit. Deleting
 * always works, and its line in the history does not count: there can only be one for each entry.
 */
export async function roomForEntries(tx: Tx, limit: number, purpose: 'expense' | 'settling'): Promise<number> {
  if (limit === 0) return Infinity
  // Every change and the deletion raise the version by one, which saves counting the history.
  const [found] = await tx
    .select({
      versions: sql<number>`coalesce(sum(${entries.version}), 0)`.mapWith(Number),
      all: count(),
      valid: count(sql`case when ${entries.deletedAt} is null then 1 end`),
    })
    .from(entries)
    .where(eq(entries.householdId, currentHousehold))
  const { versions, all, valid } = found!
  const stored = versions - (all - valid)
  return Math.max(0, purpose === 'settling' ? 3 * limit - stored : Math.min(limit - valid, 2 * limit - stored))
}

export async function assertRoom(tx: Tx, limit: number, kind: EntryRow['kind']): Promise<void> {
  if (kind === 'expense' && (await roomForEntries(tx, limit, 'expense')) > 0) return
  await assertRoomToSettle(tx, limit)
  if (kind === 'expense') {
    throw new AppError(409, 'LIMIT_REACHED', 'Diese WG hat die höchste Zahl von Buchungen erreicht.')
  }
}

export async function assertRoomToSettle(tx: Tx, limit: number): Promise<void> {
  if ((await roomForEntries(tx, limit, 'settling')) > 0) return
  const message = 'Diese WG hat keinen Platz mehr für Zahlungen und Änderungen. Auch Gelöschtes und frühere Fassungen zählen.'
  throw new AppError(409, 'TOO_MANY_ENTRIES', message)
}

/** Everybody was a member of this household on that day. */
export async function assertParticipants(tx: Tx, date: string, memberIds: string[]): Promise<void> {
  const members = await findMembers(tx, memberIds)
  if (!members.every((m) => isMemberOn(m, date))) {
    throw new AppError(400, 'NOT_MEMBER_ON_DATE', 'Nicht alle Beteiligten wohnten an diesem Datum in der WG.')
  }
}

/** Nobody's settlement is closed. Needs the lock on the household to stay true. */
export async function assertUnlocked(tx: Tx, memberIds: string[]): Promise<void> {
  const members = await findMembers(tx, memberIds)
  if (members.some((m) => m.closedAt)) {
    const message = 'Die Schlussabrechnung einer beteiligten Person ist abgeschlossen.'
    throw new AppError(409, 'ENTRY_LOCKED', message)
  }
}

export async function findMembers(tx: Tx, memberIds: string[]): Promise<Membership[]> {
  const ids = [...new Set(memberIds)]
  const members = await tx
    .select()
    .from(memberships)
    .where(and(eq(memberships.householdId, currentHousehold), inArray(memberships.id, ids)))
  if (members.length !== ids.length) {
    throw new AppError(400, 'UNKNOWN_MEMBER', 'Mindestens eine Person gehört nicht zu dieser WG.')
  }
  return members
}

/** Makes all writing in a household happen one after the other. */
export async function lockForWriting(tx: Tx, actorId: string | null, now: Date): Promise<Household> {
  const household = await lockHousehold(tx, currentHousehold)
  if (actorId !== null) {
    await tx.update(households).set({ lastActivityAt: now }).where(eq(households.id, household.id))
  }
  return household
}

export const participants = ({ payerId, toId, shares }: Pick<EntryContent, 'payerId' | 'toId' | 'shares'>) => [
  payerId,
  ...(toId === null ? [] : [toId]),
  ...shares.map((share) => share.memberId),
]

/** Neither the order of the participants nor a share of -0 instead of 0 may look like a difference. */
export function sorted(split: Split): Split {
  const byMember = (a: { memberId: string }, b: { memberId: string }) => (a.memberId < b.memberId ? -1 : 1)
  switch (split.mode) {
    case 'equal':
      return { mode: 'equal', memberIds: split.memberIds.toSorted() }
    case 'weights':
      return { mode: 'weights', weights: split.weights.toSorted(byMember) }
    case 'exact':
      return { mode: 'exact', shares: split.shares.toSorted(byMember).map((share) => ({ ...share, amount: share.amount + 0 })) }
  }
}
