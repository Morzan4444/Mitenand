import { and, asc, eq, gt, isNull, ne, sql } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import { createToken } from '../auth/tokens.js'
import type { Tx } from '../db/client.js'
import { entries, households, invites, memberships, users } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import { currentMembership, lockHousehold, memberStatus, type Household, type Membership } from './access.js'
import { todayIn } from './dates.js'

const INVITE_LIFETIME = 7 * 24 * 60 * 60 * 1000
// Arbitrary, but different from the other advisory locks.
const HOUSEHOLD_TOTAL_LOCK = 7_305_002

export type HouseholdSettings = Pick<Household, 'name' | 'currency' | 'timezone'>
type Changes<T> = { [K in keyof T]?: T[K] | undefined }

// These run outside of withHousehold, because they concern several households or somebody who is
// not a member yet.

export async function listHouseholds({ db, now }: AppDeps, userId: string) {
  const byHousehold = Map.groupBy(await membershipsOf(db, userId), (row) => row.household.id)
  return [...byHousehold.values()].flatMap((rows) => {
    const { household } = rows[0]!
    const today = todayIn(household.timezone, now())
    const me = currentMembership(rows.map((row) => row.membership), today)
    return me ? [view(household, me, today)] : []
  })
}

export async function createHousehold({ config, db, now }: AppDeps, userId: string, settings: HouseholdSettings) {
  const time = now()
  const today = todayIn(settings.timezone, time)
  return db.transaction(async (tx) => {
    await lockUser(tx, userId)
    await assertMayJoinAnother(tx, userId, config.LIMIT_HOUSEHOLDS_PER_USER, time)
    if (config.LIMIT_HOUSEHOLDS_TOTAL > 0) {
      await tx.execute(sql`select pg_advisory_xact_lock(${HOUSEHOLD_TOTAL_LOCK})`)
      const message = 'Auf diesem Server können zurzeit keine weiteren WGs erstellt werden.'
      assertBelow(config.LIMIT_HOUSEHOLDS_TOTAL, await tx.$count(households), message)
    }
    const [household] = await tx
      .insert(households)
      .values({ ...settings, lastActivityAt: time })
      .returning()
    if (!household) throw new Error('household was not created')
    return view(household, await join(tx, household.id, userId, 'admin', today), today)
  })
}

export async function showInvite(deps: AppDeps, code: string) {
  const invite = await findInvite(deps, code)
  if (!invite) throw notFound()
  return invite
}

export const isValidInvite = async (deps: AppDeps, code: string) => (await findInvite(deps, code))?.valid ?? false

async function findInvite({ db, now }: AppDeps, code: string) {
  const [invite] = await db
    .select({ householdName: households.name, expiresAt: invites.expiresAt, revokedAt: invites.revokedAt })
    .from(invites)
    .innerJoin(households, eq(households.id, invites.householdId))
    .where(eq(invites.code, code))
  return invite && { householdName: invite.householdName, valid: isOpen(invite, now()) }
}

export async function acceptInvite({ config, db, now }: AppDeps, userId: string, code: string) {
  const time = now()
  return db.transaction(async (tx) => {
    // Order of locks: user, then household. They keep the limits and the single open membership
    // intact when several people, or several households, are involved at the same time.
    await lockUser(tx, userId)
    const [found] = await tx
      .select({ invite: invites, household: households })
      .from(invites)
      .innerJoin(households, eq(households.id, invites.householdId))
      .where(eq(invites.code, code))
      .for('update')
    if (!found) throw notFound()
    const { invite, household } = found
    if (!isOpen(invite, time)) {
      throw new AppError(410, 'INVITE_INVALID', 'Die Einladung ist abgelaufen oder wurde widerrufen.')
    }

    const today = todayIn(household.timezone, time)
    const all = await tx.select().from(memberships).where(eq(memberships.householdId, household.id))
    const active = all.filter((m) => memberStatus(m, today) === 'active')
    if (active.some((m) => m.userId === userId)) {
      throw new AppError(409, 'ALREADY_MEMBER', 'Du bist bereits Mitglied dieser WG.')
    }
    assertBelow(config.LIMIT_MEMBERS, active.length, 'Diese WG hat keinen freien Platz mehr.')
    await assertMayJoinAnother(tx, userId, config.LIMIT_HOUSEHOLDS_PER_USER, time)
    return view(household, await join(tx, household.id, userId, 'member', today), today)
  })
}

// These run inside of withHousehold.

export async function getHousehold(tx: Tx, me: Membership, now: Date) {
  const [household] = await tx.select().from(households).where(eq(households.id, me.householdId))
  if (!household) throw notFound()
  return view(household, me, todayIn(household.timezone, now))
}

export async function updateHousehold(tx: Tx, me: Membership, changes: Changes<HouseholdSettings>, now: Date) {
  const current = await lockHousehold(tx, me.householdId)
  if (changes.currency && changes.currency !== current.currency) {
    // Deleted entries count as well: their history shows amounts in the old currency.
    if ((await tx.$count(entries, eq(entries.householdId, me.householdId))) > 0) {
      throw new AppError(409, 'CURRENCY_FIXED', 'Die Währung ist nicht mehr änderbar, sobald etwas gebucht wurde.')
    }
  }
  const [household] = await tx.update(households).set(changes).where(eq(households.id, me.householdId)).returning()
  if (!household) throw notFound()
  return view(household, me, todayIn(household.timezone, now))
}

export async function listMembers(tx: Tx, householdId: string, now: Date) {
  const rows = await tx
    .select({ membership: memberships, name: users.name, timezone: households.timezone })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(households, eq(households.id, memberships.householdId))
    .where(eq(memberships.householdId, householdId))
    .orderBy(asc(memberships.joinedOn), asc(users.name), asc(memberships.id))
  return rows.map(({ membership: m, name, timezone }) => ({
    id: m.id,
    name,
    role: m.role,
    joinedOn: m.joinedOn,
    leftOn: m.leftOn,
    status: memberStatus(m, todayIn(timezone, now)),
  }))
}

export async function updateMember(
  tx: Tx,
  householdId: string,
  membershipId: string,
  changes: Changes<Pick<Membership, 'role' | 'joinedOn'>>,
  now: Date,
) {
  await lockHousehold(tx, householdId)
  const ofHousehold = eq(memberships.householdId, householdId)
  const [target] = await tx.select().from(memberships).where(and(ofHousehold, eq(memberships.id, membershipId)))
  if (!target) throw notFound()

  if (changes.joinedOn && target.leftOn && changes.joinedOn > target.leftOn) {
    throw new AppError(400, 'JOINED_AFTER_LEFT', 'Das Eintrittsdatum liegt nach dem Austrittsdatum.')
  }
  if (target.role === 'admin' && changes.role === 'member') {
    // Somebody with a date of leaving will be gone soon and does not count.
    const staying = and(eq(memberships.role, 'admin'), isNull(memberships.leftOn), ne(memberships.id, target.id))
    if ((await tx.$count(memberships, and(ofHousehold, staying))) === 0) {
      throw new AppError(409, 'LAST_ADMIN', 'Es braucht mindestens eine Admin-Person.')
    }
  }
  await tx.update(memberships).set(changes).where(eq(memberships.id, target.id))
  const updated = (await listMembers(tx, householdId, now)).find((m) => m.id === target.id)
  if (!updated) throw new Error('membership vanished while locked')
  return updated
}

const inviteView = { id: invites.id, code: invites.code, expiresAt: invites.expiresAt }

export async function createInvite(tx: Tx, householdId: string, now: Date) {
  const expiresAt = new Date(now.getTime() + INVITE_LIFETIME)
  const [invite] = await tx.insert(invites).values({ householdId, code: createToken(), expiresAt }).returning(inviteView)
  if (!invite) throw new Error('invite was not created')
  return invite
}

export async function listInvites(tx: Tx, householdId: string, now: Date) {
  return tx
    .select(inviteView)
    .from(invites)
    .where(and(eq(invites.householdId, householdId), isNull(invites.revokedAt), gt(invites.expiresAt, now)))
    .orderBy(asc(invites.expiresAt), asc(invites.id))
}

export async function revokeInvite(tx: Tx, householdId: string, inviteId: string, now: Date): Promise<void> {
  const { rowCount } = await tx
    .update(invites)
    .set({ revokedAt: now })
    .where(and(eq(invites.householdId, householdId), eq(invites.id, inviteId)))
  if (!rowCount) throw notFound()
}

const isOpen = (invite: { expiresAt: Date; revokedAt: Date | null }, now: Date) =>
  invite.revokedAt === null && invite.expiresAt > now

const view = ({ id, name, currency, timezone }: Household, me: Membership, today: string) => ({
  id,
  name,
  currency,
  timezone,
  me: { id: me.id, role: me.role, status: memberStatus(me, today) },
})

const membershipsOf = (db: Pick<Tx, 'select'>, userId: string) =>
  db
    .select({ membership: memberships, household: households })
    .from(memberships)
    .innerJoin(households, eq(households.id, memberships.householdId))
    .where(eq(memberships.userId, userId))
    .orderBy(asc(households.name), asc(households.id))

async function join(tx: Tx, householdId: string, userId: string, role: Membership['role'], joinedOn: string) {
  const [membership] = await tx.insert(memberships).values({ householdId, userId, role, joinedOn }).returning()
  if (!membership) throw new Error('membership was not created')
  return membership
}

async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update')
}

/** Needs the lock on the user. */
async function assertMayJoinAnother(tx: Tx, userId: string, limit: number, now: Date): Promise<void> {
  const active = (await membershipsOf(tx, userId)).filter(
    ({ membership, household }) => memberStatus(membership, todayIn(household.timezone, now)) === 'active',
  )
  assertBelow(limit, active.length, 'Du bist bereits in der höchstmöglichen Zahl von WGs.')
}

/** A limit of 0 is switched off. */
function assertBelow(limit: number, count: number, message: string): void {
  if (limit > 0 && count >= limit) throw new AppError(409, 'LIMIT_REACHED', message)
}
