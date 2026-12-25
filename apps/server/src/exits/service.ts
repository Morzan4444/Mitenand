import type { Split } from '@wg-app/money'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { memberships, users } from '../db/schema.js'
import { AppError } from '../errors.js'
import {
  adminRequired,
  currentHousehold,
  lockHousehold,
  memberStatus,
  movedOut,
  type MemberStatus,
  type Membership,
} from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { findMember, getMember, listMemberships, membershipClosed, updateMember } from '../households/members.js'
import { assertFreePlace, isExitSetByAdmin, revokeOpenInvites } from '../households/service.js'
import { createWriteOff, loadBalances, loadPosition, type Cursor } from '../ledger/service.js'
import { bookBeforeClosing } from '../recurring/service.js'

// Everything here runs inside of withHousehold. Moving out touches no entry and no balance; the
// status of a member follows from the dates alone.

/**
 * `leftOn` is the last day. A correction may bring somebody back, if `memberLimit` leaves a place.
 *
 * Whoever has to leave must not come back with a link that they already know: an exit entered by an
 * admin ends all open invitations. For those made until it takes effect, see acceptInvite.
 */
export async function setExit(
  tx: Tx,
  me: Membership,
  membershipId: string,
  leftOn: string,
  now: Date,
  memberLimit: number,
) {
  const { target, today } = await findForExit(tx, me, membershipId, now)
  if (memberStatus(target, today) === 'movedOut' && leftOn >= today) {
    assertFreePlace(await listMemberships(tx), memberLimit, today)
  }
  const byAdmin = isExitSetByAdmin(target)
  if (byAdmin && me.role !== 'admin' && leftOn > target.leftOn!) throw exitSetByAdmin()
  if (byAdmin || me.userId !== target.userId) await revokeOpenInvites(tx, target.householdId, now)
  // Leaving earlier than an admin said does not make it the person's own decision.
  const exitSetBy = byAdmin && me.role !== 'admin' ? target.exitSetBy : me.userId
  return updateMember(tx, target.id, { leftOn, exitSetBy }, now)
}

export async function withdrawExit(tx: Tx, me: Membership, membershipId: string, now: Date): Promise<void> {
  const { target, today } = await findForExit(tx, me, membershipId, now)
  const status = memberStatus(target, today)
  if (status === 'closed') throw membershipClosed()
  if (status === 'movedOut') {
    throw new AppError(409, 'ALREADY_MOVED_OUT', 'Die Person ist bereits ausgezogen.')
  }
  if (isExitSetByAdmin(target) && me.role !== 'admin') throw exitSetByAdmin()
  await updateMember(tx, target.id, { leftOn: null, exitSetBy: null }, now)
}

const exitSetByAdmin = () =>
  new AppError(403, 'EXIT_SET_BY_ADMIN', 'Diesen Auszug können nur Admins zurücknehmen oder verschieben.')

async function findForExit(tx: Tx, me: Membership, membershipId: string, now: Date) {
  const { timezone } = await lockHousehold(tx, currentHousehold)
  const target = await findMember(tx, membershipId)
  if (me.role !== 'admin' && target.id !== me.id) throw adminRequired()
  return { target, today: todayIn(timezone, now) }
}

/**
 * `status` is the one of `me`: whoever moved out only sees their own settlements. Returns one page of
 * the entries; everything else is about all of them. Needs a snapshot, so that they match.
 */
export async function getSettlement(
  tx: Tx,
  me: Membership,
  status: MemberStatus,
  membershipId: string,
  after: Cursor | undefined,
  now: Date,
) {
  const target = await findMember(tx, membershipId)
  if (status !== 'active' && target.userId !== me.userId) throw movedOut()

  const { memberIds, ...position } = await loadPosition(tx, target.householdId, target.id, after)
  const members = await tx
    .select({ id: memberships.id, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.householdId, currentHousehold), inArray(memberships.id, memberIds)))
    .orderBy(asc(users.name), asc(memberships.id))
  return { ...position, status: (await getMember(tx, target.householdId, target.id, now)).status, members }
}

export interface Settling {
  id: string
  amount: number
  split: Split
}

/** Spreads what somebody still owes over others. The caller must be an admin. */
export async function writeOff(tx: Tx, me: Membership, membershipId: string, input: Settling, now: Date) {
  const { id: memberId, userId } = await findMember(tx, membershipId)
  // Whoever moved back in may be an admin now, but it is still their own debt.
  if (userId === me.userId) {
    throw new AppError(403, 'OWN_DEBT', 'Die eigenen Schulden kann nur jemand anderes abschreiben.')
  }
  return createWriteOff(tx, { ...input, memberId, direction: 'debt' }, me.id, now)
}

/** Gives up one's own credit in favour of others. */
export async function waive(tx: Tx, me: Membership, membershipId: string, input: Settling, now: Date) {
  const { id: memberId, userId } = await findMember(tx, membershipId)
  if (userId !== me.userId) {
    throw new AppError(403, 'NOT_YOUR_CREDIT', 'Auf ein Guthaben kann nur die Person selbst verzichten.')
  }
  return createWriteOff(tx, { ...input, memberId, direction: 'credit' }, me.id, now)
}

/** Locks all entries with this member for good. The caller must be an admin. */
export async function closeSettlement(tx: Tx, membershipId: string, now: Date) {
  const { id: householdId, timezone } = await lockHousehold(tx, currentHousehold)
  const target = await findMember(tx, membershipId)
  const today = todayIn(timezone, now)
  const status = memberStatus(target, today)
  if (status === 'closed') throw membershipClosed()
  if (status === 'active') throw new AppError(409, 'NOT_MOVED_OUT', 'Die Person ist noch nicht ausgezogen.')
  await bookBeforeClosing(tx, target, today, now)
  const balance = (await loadBalances(tx, householdId)).get(target.id) ?? 0
  if (balance !== 0) {
    throw new AppError(409, 'BALANCE_NOT_ZERO', 'Die Abrechnung lässt sich erst mit Saldo 0 abschliessen.')
  }
  await tx
    .update(memberships)
    .set({ closedAt: now })
    .where(and(eq(memberships.householdId, currentHousehold), eq(memberships.id, target.id)))
  return getMember(tx, householdId, target.id, now)
}
