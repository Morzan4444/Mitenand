import type { Split } from '@wg-app/money'
import { and, eq } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { memberships } from '../db/schema.js'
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
import { assertFreePlace, listMembers, revokeOpenInvites } from '../households/service.js'
import { loadBalances, loadPosition } from '../ledger/balances.js'
import { createWriteOff } from '../ledger/entries.js'
import type { Cursor } from '../ledger/views.js'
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
  const byAdmin = target.exitSetByAdmin
  const isOther = me.userId !== target.userId
  if (byAdmin && me.role !== 'admin' && leftOn > target.leftOn!) throw exitSetByAdmin()
  if (byAdmin || isOther) await revokeOpenInvites(tx, target.householdId, now)
  // Saving the same date again decides nothing, unless an admin confirms what the person had entered.
  if (leftOn === target.leftOn && (byAdmin || !isOther)) return updateMember(tx, target.id, { leftOn }, now)
  // Leaving earlier than an admin said does not make it the person's own decision.
  const staysByAdmin = byAdmin && me.role !== 'admin'
  return updateMember(tx, target.id, { leftOn, exitSetByAdmin: isOther || staysByAdmin, exitSetAt: now }, now)
}

export async function withdrawExit(tx: Tx, me: Membership, membershipId: string, now: Date): Promise<void> {
  const { target, today } = await findForExit(tx, me, membershipId, now)
  const status = memberStatus(target, today)
  if (status === 'closed') throw membershipClosed()
  if (status === 'movedOut') {
    throw new AppError(409, 'ALREADY_MOVED_OUT', 'Die Person ist bereits ausgezogen.')
  }
  if (target.exitSetByAdmin && me.role !== 'admin') throw exitSetByAdmin()
  await updateMember(tx, target.id, { leftOn: null, exitSetByAdmin: false, exitSetAt: null }, now)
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
  const everybody = await listMembers(tx, target.householdId, now)
  const shown = everybody.filter(({ id }) => memberIds.includes(id))
  const members = shown.map(({ id, name, joinedOn, leftOn, status }) => {
    // Somebody who moved out learns when the others lived here only where a name alone is ambiguous.
    const isAmbiguous = shown.filter((other) => other.name === name).length > 1
    return { id, name, ...(isAmbiguous && { stay: { joinedOn, leftOn, status } }) }
  })
  const { status: targetStatus } = everybody.find(({ id }) => id === target.id)!
  return { ...position, status: targetStatus, members }
}

export interface Settling {
  id: string
  amount: number
  split: Split
}

/** Spreads what somebody still owes over others. The caller must be an admin. */
export async function writeOff(tx: Tx, me: Membership, membershipId: string, input: Settling, limit: number, now: Date) {
  const { id: memberId, userId } = await findMember(tx, membershipId)
  // Whoever moved back in may be an admin now, but it is still their own debt.
  if (userId === me.userId) {
    throw new AppError(403, 'OWN_DEBT', 'Die eigenen Schulden kann nur jemand anderes abschreiben.')
  }
  return createWriteOff(tx, { ...input, memberId, direction: 'debt' }, me.id, limit, now)
}

/** Gives up one's own credit in favour of others. */
export async function waive(tx: Tx, me: Membership, membershipId: string, input: Settling, limit: number, now: Date) {
  const { id: memberId, userId } = await findMember(tx, membershipId)
  if (userId !== me.userId) {
    throw new AppError(403, 'NOT_YOUR_CREDIT', 'Auf ein Guthaben kann nur die Person selbst verzichten.')
  }
  return createWriteOff(tx, { ...input, memberId, direction: 'credit' }, me.id, limit, now)
}

/**
 * Locks all entries with this member for good. The caller must be an admin. Returns null if the
 * balance is not 0. That is no error in here, because what was still due has just been booked and has
 * to stay: only then can everybody see what is open.
 */
export async function closeSettlement(tx: Tx, membershipId: string, limit: number, now: Date) {
  const { id: householdId, timezone } = await lockHousehold(tx, currentHousehold)
  const target = await findMember(tx, membershipId)
  const today = todayIn(timezone, now)
  const status = memberStatus(target, today)
  if (status === 'closed') throw membershipClosed()
  if (status === 'active') throw new AppError(409, 'NOT_MOVED_OUT', 'Die Person ist noch nicht ausgezogen.')
  // Whoever is not active and not closed has left.
  await bookBeforeClosing(tx, { ...target, leftOn: target.leftOn! }, today, limit, now)
  const balance = (await loadBalances(tx, householdId)).get(target.id) ?? 0
  if (balance !== 0) return null
  await tx
    .update(memberships)
    .set({ closedAt: now })
    .where(and(eq(memberships.householdId, currentHousehold), eq(memberships.id, target.id)))
  return getMember(tx, householdId, target.id, now)
}
