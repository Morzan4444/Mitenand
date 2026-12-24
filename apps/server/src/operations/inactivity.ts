import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { emailOutbox, households, inactivityWarnings, jobRuns, memberships, users } from '../db/schema.js'
import { loggable } from '../errors.js'
import { memberStatus } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { loadBalances } from '../ledger/service.js'
import { enqueueMail, isQueueFull } from '../mail/outbox.js'
import { inactivityMail } from './mails.js'

const DAY = 24 * 60 * 60_000
/** When the warnings are due, counted from the last activity. */
const STAGES = [
  { stage: 1, months: 10, days: 0 },
  { stage: 2, months: 11, days: 0 },
  { stage: 3, months: 11, days: 15 },
]
const FINAL_STAGE = 3
const DELETED_AFTER_MONTHS = 12
/** Shortest time between the delivery of the last warning and the deletion. */
const NOTICE_PERIOD = 14 * DAY
/** After this time, a warning that could not be delivered to anybody is replaced by a new one. */
const REPEATED_AFTER = 7 * DAY
/** After a longer break of the server, the last warnings are sent again. */
const LONGEST_BREAK = 3 * DAY
/** Shorter than ten months, however long these are; what is really due is decided in `handle`. */
const SURELY_ACTIVE = 300 * DAY

type Deps = Pick<AppDeps, 'config' | 'db' | 'now'>

/**
 * Warns the members of households that nobody has used for a long time, and finally deletes them.
 * Runs once a day; may be repeated and run in parallel.
 */
export async function cleanUpInactive(deps: Deps, signal?: AbortSignal): Promise<void> {
  const { db, now } = deps
  await dropOutdatedWarnings(deps)
  await renewAfterBreak(deps)
  const candidates = await db
    .select({ id: households.id })
    .from(households)
    .where(lte(households.lastActivityAt, new Date(now().getTime() - SURELY_ACTIVE)))
    .orderBy(asc(households.lastActivityAt))
  for (const { id } of candidates) {
    if (signal?.aborted) return
    try {
      const deleted = await db.transaction((tx) => handle(deps, tx, id))
      // After the commit. Should it fail, removeOrphanedFiles finds the files later.
      if (deleted) await rm(join(deps.config.UPLOAD_DIR, id), { recursive: true, force: true })
    } catch (error) {
      console.error(`Cleaning up household ${id} failed:`, loggable(error))
    }
  }
}

/** Warns or deletes, whatever is due. Returns whether the household was deleted. */
async function handle({ config, now }: Deps, tx: Tx, householdId: string): Promise<boolean> {
  // The users first, like everybody who needs both: a new warning refers to them. From here on, none of
  // them can delete the account, so no mail goes to an address that was just removed.
  const members = tx.select({ id: memberships.userId }).from(memberships).where(eq(memberships.householdId, householdId))
  await tx.select({ id: users.id }).from(users).where(inArray(users.id, members)).orderBy(asc(users.id)).for('key share')
  // Under the lock, so that nobody can use the household between this look and its deletion.
  const [locked] = await tx.select().from(households).where(eq(households.id, householdId)).for('update')
  if (!locked) return false
  const time = now()
  const { lastActivityAt } = locked
  const due = STAGES.findLast(({ months, days }) => addMonths(lastActivityAt, months, days) <= time)
  if (!due) return false
  const endOfPeriod = addMonths(lastActivityAt, DELETED_AFTER_MONTHS)

  const people = await listPeople(tx, householdId)
  if (people.every((person) => person.deletedAt !== null)) {
    // Nobody can reach the data any more, so there is nobody to warn either.
    if (endOfPeriod > time) return false
    await deleteHousehold(tx, householdId)
    return true
  }

  const warnings = await tx
    .select()
    .from(inactivityWarnings)
    .where(and(eq(inactivityWarnings.householdId, householdId), eq(inactivityWarnings.stage, due.stage)))
  // Whoever deleted the account since can neither react nor tell the others.
  const valid = warnings.filter(({ userId }) => people.some((p) => p.member.userId === userId && !p.deletedAt))
  const delivered = valid.flatMap(({ deliveredAt }) => deliveredAt?.getTime() ?? [])
  if (delivered.length > 0) {
    // Only the last warning counts: after a long failure of the server, an early one may be the only
    // one, and nobody could have reacted to it.
    const isAnnounced = due.stage === FINAL_STAGE && Math.min(...delivered) + NOTICE_PERIOD <= time.getTime()
    if (!isAnnounced || endOfPeriod > time) return false
    await deleteHousehold(tx, householdId)
    return true
  }

  const isRecent = valid.some(({ queuedAt }) => queuedAt.getTime() + REPEATED_AFTER > time.getTime())
  if (isRecent || (await isWaiting(tx, idsOf(valid)))) return false
  // It would only wait there and announce a day that is too early by then. The next run tries again.
  if (await isQueueFull(tx, config, 'notice')) return false
  await dropWarnings(tx, idsOf(warnings))
  const earliest = new Date(Math.max(endOfPeriod.getTime(), time.getTime() + NOTICE_PERIOD))
  const content = {
    householdId,
    householdName: locked.name,
    deletedOn: todayIn(locked.timezone, earliest),
    hasOpenBalances: [...(await loadBalances(tx, householdId)).values()].some((balance) => balance !== 0),
  }
  // Nobody at all if the remaining accounts have no confirmed address. Then the household stays.
  for (const { userId, email, mayOpen } of findRecipients(people, todayIn(locked.timezone, time))) {
    const [warning] = await tx
      .insert(inactivityWarnings)
      .values({ householdId, stage: due.stage, userId, queuedAt: time })
      .returning({ id: inactivityWarnings.id })
    const mail = inactivityMail(config, { ...content, mayOpen })
    await enqueueMail(tx, { to: email, ...mail, priority: 'notice', inactivityWarningId: warning!.id })
  }
  return false
}

type Person = Awaited<ReturnType<typeof listPeople>>[number]

/** Everybody who ever lived there, also without an account by now. */
const listPeople = (tx: Tx, householdId: string) =>
  tx
    .select({
      member: memberships,
      email: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      deletedAt: users.deletedAt,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.householdId, householdId))

/** Whoever lives there; if everybody has moved out, the admins who left last, or else all others. */
function findRecipients(people: Person[], today: string) {
  const reachable = people.flatMap(({ member, email, emailVerifiedAt }) => {
    if (!email || !emailVerifiedAt) return []
    const { userId } = member
    // Somebody who came back may have a closed membership and an open one.
    const mayOpen = people.some((p) => p.member.userId === userId && p.member.closedAt === null)
    return [{ member, userId, email, mayOpen }]
  })
  const once = (chosen: typeof reachable) => [...new Map(chosen.map((person) => [person.userId, person])).values()]

  const isActive = ({ member }: Pick<Person, 'member'>) => memberStatus(member, today) === 'active'
  if (people.some(isActive)) return once(reachable.filter(isActive))
  const isAdmin = ({ member }: Pick<Person, 'member'>) => member.role === 'admin'
  const lastDay = people.filter(isAdmin).map(({ member }) => member.leftOn ?? '').sort().at(-1)
  const lastAdmins = reachable.filter((person) => isAdmin(person) && person.member.leftOn === lastDay)
  return once(lastAdmins.length > 0 ? lastAdmins : reachable)
}

/** Its warnings and their waiting mails go with it. */
/** Needs the lock on the household. */
export async function deleteHousehold(tx: Tx, householdId: string): Promise<void> {
  const warnings = await tx
    .select({ id: inactivityWarnings.id })
    .from(inactivityWarnings)
    .where(eq(inactivityWarnings.householdId, householdId))
  await dropWarnings(tx, idsOf(warnings))
  await tx.delete(households).where(eq(households.id, householdId))
}

async function isWaiting(tx: Tx, warningIds: string[]): Promise<boolean> {
  const waiting = and(
    inArray(emailOutbox.inactivityWarningId, warningIds),
    isNull(emailOutbox.sentAt),
    isNotNull(emailOutbox.text),
  )
  return (await tx.$count(emailOutbox, waiting)) > 0
}

/** Once a household is used again, it starts from the beginning. */
async function dropOutdatedWarnings({ db }: Deps): Promise<void> {
  await db.transaction(async (tx) => {
    const outdated = await tx
      .select({ id: inactivityWarnings.id })
      .from(inactivityWarnings)
      .innerJoin(households, eq(households.id, inactivityWarnings.householdId))
      .where(lt(inactivityWarnings.queuedAt, households.lastActivityAt))
    await dropWarnings(tx, idsOf(outdated))
  })
}

/**
 * While the server was down, nobody could open a household to keep it. After a longer break, the last
 * warnings are therefore forgotten, so that new ones with another two weeks follow.
 */
async function renewAfterBreak({ db, now }: Deps): Promise<void> {
  const time = now()
  await db.transaction(async (tx) => {
    const thisJob = eq(jobRuns.name, 'cleanUpInactive')
    const [previous] = await tx.select().from(jobRuns).where(thisJob).for('update')
    if (!previous || time.getTime() - previous.ranAt.getTime() > LONGEST_BREAK) {
      const last = eq(inactivityWarnings.stage, FINAL_STAGE)
      await dropWarnings(tx, idsOf(await tx.select({ id: inactivityWarnings.id }).from(inactivityWarnings).where(last)))
    }
    await tx
      .insert(jobRuns)
      .values({ name: 'cleanUpInactive', ranAt: time })
      .onConflictDoUpdate({ target: jobRuns.name, set: { ranAt: time } })
  })
}

const idsOf = (rows: { id: string }[]) => rows.map((row) => row.id)

/** Also withdraws the mails that did not go out yet. */
async function dropWarnings(tx: Tx, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  await tx.delete(emailOutbox).where(and(inArray(emailOutbox.inactivityWarningId, ids), isNull(emailOutbox.sentAt)))
  await tx.delete(inactivityWarnings).where(inArray(inactivityWarnings.id, ids))
}

/** The same day `months` later, or the last one of a shorter month, and then `days` more. */
function addMonths(start: Date, months: number, days = 0): Date {
  const result = new Date(start)
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
  result.setUTCDate(Math.min(start.getUTCDate(), lastDay) + days)
  return result
}
