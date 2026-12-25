import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import { unauthenticated } from '../auth/sessions.js'
import { throttle } from '../auth/throttle.js'
import { createToken } from '../auth/tokens.js'
import type { Tx } from '../db/client.js'
import { LOCKS } from '../db/locks.js'
import { entries, households, invites, memberships, users } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import { currentMembership, lockHousehold, memberStatus, type Household, type Membership } from './access.js'
import { todayIn } from './dates.js'
import { DAY } from '../units.js'

const INVITE_LIFETIME = 7 * DAY
/** Enough for every day; a single one serves any number of people. */
const MAX_OPEN_INVITES = 10

export type HouseholdSettings = Pick<Household, 'name' | 'currency' | 'timezone'>
export type Changes<T> = { [K in keyof T]?: T[K] | undefined }

// These run outside of withHousehold, because they concern several households or somebody who is
// not a member yet.

export async function listHouseholds({ db, now }: AppDeps, userId: string) {
  const byHousehold = Map.groupBy(await membershipsOf(db, userId), (row) => row.household.id)
  return [...byHousehold.values()].flatMap((rows) => {
    const { household } = rows[0]!
    const today = todayIn(household.timezone, now())
    const me = currentMembership(rows.map((row) => row.membership), today)
    return me ? [view(household, me, rows.map((row) => row.membership), today)] : []
  })
}

export async function createHousehold({ config, db, now }: AppDeps, userId: string, settings: HouseholdSettings) {
  const time = now()
  const today = todayIn(settings.timezone, time)
  return db.transaction(async (tx) => {
    await lockUser(tx, userId)
    await assertMayJoinAnother(tx, userId, config.LIMIT_HOUSEHOLDS_PER_USER, time)
    if (config.LIMIT_HOUSEHOLDS_TOTAL > 0) {
      await tx.execute(sql`select pg_advisory_xact_lock(${LOCKS.householdTotal})`)
      const message = 'Auf diesem Server können zurzeit keine weiteren WGs erstellt werden.'
      assertBelow(config.LIMIT_HOUSEHOLDS_TOTAL, await tx.$count(households), message)
    }
    const max = config.LIMIT_HOUSEHOLD_CREATIONS_PER_DAY
    // Last, and undone together with the rest, so that only households that really came about count.
    if (max > 0) await throttle(tx, `household:created:${userId}`, { max, windowMs: DAY }, time)
    const [household] = await tx
      .insert(households)
      .values({ ...settings, lastActivityAt: time })
      .returning()
    if (!household) throw new Error('household was not created')
    const me = await join(tx, household.id, userId, 'admin', today)
    return view(household, me, [me], today)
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
    // Order of locks everywhere: user, then household, then its rows. They keep the limits and the
    // single open membership intact when several people or households are involved at the same time.
    await lockUser(tx, userId)
    const readInvite = () => tx.select().from(invites).where(eq(invites.code, code))
    const [found] = await readInvite()
    if (!found) throw notFound()
    const household = await lockHousehold(tx, found.householdId)
    // Whoever revokes it holds the lock on the household, so it is only certain now.
    const [invite] = await readInvite()
    if (!invite) throw notFound()
    if (!isOpen(invite, time)) {
      throw new AppError(410, 'INVITE_INVALID', 'Die Einladung ist abgelaufen oder wurde widerrufen.')
    }

    const today = todayIn(household.timezone, time)
    const all = await tx.select().from(memberships).where(eq(memberships.householdId, household.id))
    if (all.some((m) => m.userId === userId && memberStatus(m, today) === 'active')) {
      throw new AppError(409, 'ALREADY_MEMBER', 'Du bist bereits Mitglied dieser WG.')
    }
    // Links from before the exit may still be known to the person. Only somebody who knows about the
    // exit can invite them back, so the link must come from a later day, and from after the exit was
    // entered: its date may lie in the past.
    const invitedOn = todayIn(household.timezone, invite.createdAt)
    const isTooOld = ({ leftOn, exitSetAt }: Membership) =>
      leftOn !== null && (invitedOn <= leftOn || (exitSetAt !== null && invite.createdAt < exitSetAt))
    if (all.some((m) => m.userId === userId && isTooOld(m))) {
      const message = 'Die Einladung stammt aus der Zeit vor deinem Auszug. Für die Rückkehr braucht es eine neue.'
      throw new AppError(410, 'INVITE_BEFORE_EXIT', message)
    }
    assertFreePlace(all, config.LIMIT_MEMBERS, today)
    await assertMayJoinAnother(tx, userId, config.LIMIT_HOUSEHOLDS_PER_USER, time)
    const me = await join(tx, household.id, userId, 'member', today)
    if (!hasAdminToTheEnd([...all, me], today)) {
      const message = 'Alle Admins dieser WG ziehen aus. Bitte sie, vor deiner Einladung jemand anderen zum Admin zu machen.'
      throw new AppError(409, 'HOUSEHOLD_WITHOUT_ADMIN', message)
    }
    return view(household, me, [...all.filter((m) => m.userId === userId), me], today)
  })
}

// These run inside of withHousehold.

export async function getHousehold(tx: Tx, me: Membership, now: Date) {
  const [household] = await tx.select().from(households).where(eq(households.id, me.householdId))
  if (!household) throw notFound()
  return view(household, me, await ownMemberships(tx, me), todayIn(household.timezone, now))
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
  return view(household, me, await ownMemberships(tx, me), todayIn(household.timezone, now))
}

/** For use inside the server only, because of `userId`. */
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
    userId: m.userId,
    name,
    role: m.role,
    joinedOn: m.joinedOn,
    leftOn: m.leftOn,
    status: memberStatus(m, todayIn(timezone, now)),
    exitSetByAdmin: m.exitSetByAdmin,
  }))
}

/** Without the user ids: they would tell which memberships of somebody else belong together. */
export async function listMembersFor(tx: Tx, me: Membership, now: Date) {
  const members = await listMembers(tx, me.householdId, now)
  return members.map(({ userId, ...member }) => ({ ...member, isSelf: userId === me.userId }))
}

const ownMemberships = (tx: Tx, { householdId, userId }: Membership) =>
  tx
    .select()
    .from(memberships)
    .where(and(eq(memberships.householdId, householdId), eq(memberships.userId, userId)))

/**
 * Whoever lives here must have an admin among them until the last day of the last one, as far as it
 * is known today. Call it with the members as they are after a change, while the household is locked.
 */
export function assertAdminRemains(members: Membership[], today: string): void {
  if (!hasAdminToTheEnd(members, today)) {
    throw new AppError(409, 'LAST_ADMIN', 'Es braucht mindestens eine Admin-Person, solange jemand in der WG wohnt.')
  }
}

function hasAdminToTheEnd(members: Membership[], today: string): boolean {
  const active = members.filter((m) => memberStatus(m, today) === 'active')
  const lastDay = (m: Membership) => m.leftOn ?? '9999-12-31'
  const staysToTheEnd = (m: Membership) => active.every((other) => lastDay(other) <= lastDay(m))
  return active.length === 0 || active.some((m) => m.role === 'admin' && staysToTheEnd(m))
}

/** Needs the lock on the household. */
export function assertFreePlace(members: Membership[], limit: number, today: string): void {
  const active = members.filter((m) => memberStatus(m, today) === 'active')
  assertBelow(limit, active.length, 'Diese WG hat keinen freien Platz mehr.')
}

const inviteView = { id: invites.id, code: invites.code, expiresAt: invites.expiresAt }

/** Needs the lock on the household. */
export async function createInvite(tx: Tx, householdId: string, now: Date) {
  assertBelow(MAX_OPEN_INVITES, await tx.$count(invites, isOpenIn(householdId, now)), 'Es gibt schon 10 offene Einladungen.')
  const [invite] = await tx
    .insert(invites)
    .values({ householdId, code: createToken(), createdAt: now, expiresAt: new Date(now.getTime() + INVITE_LIFETIME) })
    .returning(inviteView)
  if (!invite) throw new Error('invite was not created')
  return invite
}

export async function listInvites(tx: Tx, householdId: string, now: Date) {
  return tx
    .select(inviteView)
    .from(invites)
    .where(isOpenIn(householdId, now))
    .orderBy(asc(invites.expiresAt), asc(invites.id))
}

export async function revokeInvite(tx: Tx, householdId: string, inviteId: string, now: Date): Promise<void> {
  const { rowCount } = await tx
    .update(invites)
    .set({ revokedAt: now })
    .where(and(eq(invites.householdId, householdId), eq(invites.id, inviteId)))
  if (!rowCount) throw notFound()
}

/**
 * For when somebody who may know the links must not decide any more who gets in. Needs the lock on
 * the household.
 */
export async function revokeOpenInvites(tx: Tx, householdId: string, now: Date): Promise<void> {
  await tx.update(invites).set({ revokedAt: now }).where(isOpenIn(householdId, now))
}

const isOpenIn = (householdId: string, now: Date) =>
  and(eq(invites.householdId, householdId), isNull(invites.revokedAt), gt(invites.expiresAt, now))

const isOpen = (invite: { expiresAt: Date; revokedAt: Date | null }, now: Date) =>
  invite.revokedAt === null && invite.expiresAt > now

const view = ({ id, name, currency, timezone }: Household, me: Membership, own: Membership[], today: string) => ({
  id,
  name,
  currency,
  timezone,
  me: { id: me.id, role: me.role, status: memberStatus(me, today) },
  openSettlements: own.filter((m) => memberStatus(m, today) === 'movedOut').map((m) => m.id),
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
  const existing = and(eq(users.id, userId), isNull(users.deletedAt))
  const [user] = await tx.select({ id: users.id }).from(users).where(existing).for('update')
  // Deleted since the request began.
  if (!user) throw unauthenticated()
}

/** Needs the lock on the user. */
async function assertMayJoinAnother(tx: Tx, userId: string, limit: number, now: Date): Promise<void> {
  const active = (await membershipsOf(tx, userId)).filter(
    ({ membership, household }) => memberStatus(membership, todayIn(household.timezone, now)) === 'active',
  )
  assertBelow(limit, active.length, 'Du bist bereits in der höchstmöglichen Zahl von WGs.')
}

/** A limit of 0 is switched off. */
export function assertBelow(limit: number, count: number, message: string): void {
  if (limit > 0 && count >= limit) throw new AppError(409, 'LIMIT_REACHED', message)
}
