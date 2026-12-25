import { and, eq } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { memberships, users } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import { listExpensesOutside } from '../ledger/service.js'
import { currentHousehold, lockHousehold, type Membership } from './access.js'
import { todayIn } from './dates.js'
import { assertAdminRemains, listMembers, revokeOpenInvites, type Changes } from './service.js'

// Everything here runs inside of withHousehold.

export async function findMember(tx: Tx, membershipId: string): Promise<Membership> {
  const [member] = await tx.select().from(memberships).where(isMember(membershipId))
  if (!member) throw notFound()
  return member
}

/**
 * The only way to change a role or the dates of a membership. Admins know the links of all open
 * invitations, so these end when one of them leaves or is no admin any more.
 */
export async function updateMember(
  tx: Tx,
  membershipId: string,
  changes: Changes<Pick<Membership, 'role' | 'joinedOn' | 'leftOn' | 'exitSetByAdmin' | 'exitSetAt'>>,
  now: Date,
) {
  const household = await lockHousehold(tx, currentHousehold)
  const target = await findMember(tx, membershipId)
  if (changes.joinedOn !== undefined || changes.leftOn !== undefined) {
    const leftOn = changes.leftOn === undefined ? target.leftOn : changes.leftOn
    await assertDates(tx, target, changes.joinedOn ?? target.joinedOn, leftOn)
  }
  await tx.update(memberships).set(changes).where(isMember(target.id))
  if (target.role === 'admin' && (changes.role === 'member' || changes.leftOn)) {
    await revokeOpenInvites(tx, household.id, now)
  }
  assertAdminRemains(await listMemberships(tx), todayIn(household.timezone, now))
  return getMember(tx, household.id, target.id, now)
}

export const listMemberships = (tx: Tx) =>
  tx.select().from(memberships).where(eq(memberships.householdId, currentHousehold))

/** A member as the list of members shows it. */
export async function getMember(tx: Tx, householdId: string, membershipId: string, now: Date) {
  const member = (await listMembers(tx, householdId, now)).find((m) => m.id === membershipId)
  if (!member) throw notFound()
  const { userId: _, ...shown } = member
  return shown
}

export const membershipClosed = () =>
  new AppError(409, 'MEMBERSHIP_CLOSED', 'Die Schlussabrechnung dieser Person ist abgeschlossen.')

async function assertDates(tx: Tx, target: Membership, joinedOn: string, leftOn: string | null): Promise<void> {
  if (target.closedAt) throw membershipClosed()
  if (leftOn !== null && joinedOn > leftOn) {
    throw new AppError(400, 'JOINED_AFTER_LEFT', 'Das Eintrittsdatum liegt nach dem Austrittsdatum.')
  }
  if (target.leftOn !== null && (leftOn === null || leftOn > target.leftOn)) await assertAccountExists(tx, target)
  const others = (await listMemberships(tx)).filter((m) => m.userId === target.userId && m.id !== target.id)
  if (others.some((m) => (leftOn === null || m.joinedOn <= leftOn) && (m.leftOn === null || joinedOn <= m.leftOn))) {
    const message = 'Die Person hat in diesem Zeitraum bereits eine andere Mitgliedschaft in dieser WG.'
    throw new AppError(409, 'MEMBERSHIPS_OVERLAP', message)
  }
  const { entries, more } = await listExpensesOutside(tx, target.id, joinedOn, leftOn)
  if (entries.length > 0) {
    const message = 'Es gibt Ausgaben mit dieser Person ausserhalb der Zeit, in der sie in der WG wohnt.'
    throw new AppError(409, 'EXPENSES_AFTER_EXIT', message, undefined, { entries, more })
  }
}

/** Nobody could act for this member any more, not even as an admin. */
async function assertAccountExists(tx: Tx, { userId }: Membership): Promise<void> {
  const [user] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, userId))
  if (user?.deletedAt) {
    throw new AppError(409, 'ACCOUNT_DELETED', 'Die Person hat ihr Konto gelöscht und kann nicht zurückkehren.')
  }
}

const isMember = (id: string) => and(eq(memberships.householdId, currentHousehold), eq(memberships.id, id))
