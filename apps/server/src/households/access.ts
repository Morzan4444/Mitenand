import { and, eq, lte, sql, type SQL } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { AppDeps } from '../app.js'
import { requireUser } from '../auth/sessions.js'
import type { Db, Tx } from '../db/client.js'
import { households, memberships } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import { todayIn } from './dates.js'
import { DAY } from '../units.js'

export type Household = typeof households.$inferSelect
export type Membership = typeof memberships.$inferSelect
export type MemberStatus = 'active' | 'movedOut' | 'closed'

/** Active up to and including the day of leaving. */
export function memberStatus(m: Pick<Membership, 'leftOn' | 'closedAt'>, today: string): MemberStatus {
  if (m.closedAt) return 'closed'
  return m.leftOn === null || today <= m.leftOn ? 'active' : 'movedOut'
}

export function isMemberOn(m: Pick<Membership, 'joinedOn' | 'leftOn'>, date: string): boolean {
  return m.joinedOn <= date && (m.leftOn === null || date <= m.leftOn)
}

/**
 * Whoever moves back in has several memberships in one household. The active one counts, otherwise
 * the latest that is not closed yet. Closed ones give no access any more.
 */
export function currentMembership(own: Membership[], today: string): Membership | undefined {
  const latestFirst = own.toSorted((a, b) => b.joinedOn.localeCompare(a.joinedOn))
  return (
    latestFirst.find((m) => memberStatus(m, today) === 'active') ??
    latestFirst.find((m) => memberStatus(m, today) === 'movedOut')
  )
}

/** The household that `withHousehold` opened the transaction for; null outside of it. */
export const currentHousehold = sql<string>`nullif(current_setting('app.household_id', true), '')::uuid`

export const movedOut = () => new AppError(403, 'MOVED_OUT', 'Du bist aus dieser WG ausgezogen.')
export const adminRequired = () => new AppError(403, 'ADMIN_REQUIRED', 'Das dürfen nur Admins.')

interface HouseholdContext {
  userId: string
  householdId: string
}

/**
 * Runs `fn` in a transaction that can only see and change the rows of this household. Always use
 * the given `tx`, never `deps.db`, inside `fn`.
 *
 * - Strangers, people whose settlement is closed and unknown or malformed ids: 404.
 * - `allow: 'active'` (default) rejects people who moved out with 403, `'any'` admits them.
 * - `admin: true` requires an active admin, whatever `allow` says.
 * - `lock: true` locks the household before looking at the membership, so that nobody who is demoted
 *   or moves out in the meantime can finish what they started. Needed for everything that writes, and
 *   therefore the default with `admin: true`; only a mere read may set it to false there.
 * - `snapshot: true` is for reading only: all queries see the household at the same moment.
 */
export async function withHousehold<T>(
  { db, now }: Pick<AppDeps, 'db' | 'now'>,
  ctx: HouseholdContext & { allow?: 'active' | 'any'; admin?: boolean; lock?: boolean; snapshot?: boolean },
  fn: (tx: Tx, me: Membership, status: MemberStatus) => Promise<T>,
): Promise<T> {
  assertUuid(ctx.householdId)
  const run = async (tx: Tx) => {
    await enterHousehold(tx, ctx.householdId)
    if (ctx.lock ?? ctx.admin) await lockHousehold(tx, ctx.householdId)
    const { me, status } = await findAccess(tx, ctx, now())
    if (status !== 'active' && ctx.allow !== 'any') throw movedOut()
    if (ctx.admin && (status !== 'active' || me.role !== 'admin')) {
      throw adminRequired()
    }
    return fn(tx, me, status)
  }
  return db.transaction(run, ctx.snapshot ? { isolationLevel: 'repeatable read', accessMode: 'read only' } : undefined)
}

/**
 * Like `withHousehold`, but on behalf of nobody and without any check of access. Only for jobs that
 * the server runs by itself, never for something that a request asked for.
 */
export async function withHouseholdAsSystem<T>(
  { db }: Pick<AppDeps, 'db'>,
  householdId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await enterHousehold(tx, householdId)
    return fn(tx)
  })
}

/**
 * Like `withHouseholdAsSystem`, for one part of a transaction that also concerns other tables or
 * households. Who may do it is up to the caller.
 */
export async function inHousehold<T>(tx: Tx, householdId: string, fn: () => Promise<T>): Promise<T> {
  await enterHousehold(tx, householdId)
  const result = await fn()
  // After an error the transaction is over anyway.
  await tx.execute(sql`set local role none`)
  await tx.execute(sql`select set_config('app.household_id', '', true)`)
  return result
}

async function enterHousehold(tx: Tx, householdId: string): Promise<void> {
  // Both settings end with the transaction, so a pooled connection never keeps them.
  await tx.execute(sql`set local role wgapp_app`)
  await tx.execute(sql`select set_config('app.household_id', ${householdId}, true)`)
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Only set on routes in the household scope, see scope.ts. */
    household: HouseholdContext
  }
}

/**
 * Turns strangers away before the body is even parsed, so that no validation error can tell them
 * anything. It does not replace `withHousehold`, which checks status and role.
 */
export async function requireMembership(req: FastifyRequest): Promise<void> {
  const { db, now } = req.server.deps
  const { id: userId } = await requireUser(req)
  const { hid: householdId } = req.params as { hid: string }
  assertUuid(householdId)
  req.household = { userId, householdId }
  const { lastActivityAt } = await findAccess(db, req.household, now())
  await recordVisit(db, householdId, lastActivityAt, now())
}

/** Opening a household keeps it from being deleted as unused. Written at most once a day. */
async function recordVisit(db: Db, householdId: string, lastActivityAt: Date, now: Date): Promise<void> {
  const dayAgo = new Date(now.getTime() - DAY)
  if (lastActivityAt > dayAgo) return
  await db
    .update(households)
    .set({ lastActivityAt: now })
    .where(and(eq(households.id, householdId), lte(households.lastActivityAt, dayAgo)))
}

/** Locks the household until the end of the transaction. Take it before checks that others could overtake. */
export async function lockHousehold(tx: Tx, householdId: string | SQL<string>): Promise<Household> {
  const [household] = await tx.select().from(households).where(eq(households.id, householdId)).for('update')
  if (!household) throw notFound()
  return household
}

async function findAccess(db: Db | Tx, { userId, householdId }: HouseholdContext, now: Date) {
  const rows = await db
    .select({ membership: memberships, timezone: households.timezone, lastActivityAt: households.lastActivityAt })
    .from(memberships)
    .innerJoin(households, eq(households.id, memberships.householdId))
    .where(and(eq(memberships.householdId, householdId), eq(memberships.userId, userId)))
  const [first] = rows
  if (!first) throw notFound()
  const today = todayIn(first.timezone, now)
  const me = currentMembership(rows.map((row) => row.membership), today)
  if (!me) throw notFound()
  return { me, status: memberStatus(me, today), lastActivityAt: first.lastActivityAt }
}

function assertUuid(id: string): void {
  if (!z.uuid().safeParse(id).success) throw notFound()
}
