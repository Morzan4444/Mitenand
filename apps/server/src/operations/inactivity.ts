import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { emailOutbox, households, inactivityWarnings, memberships, users } from '../db/schema.js'
import { loggable } from '../errors.js'
import { memberStatus } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { loadBalances } from '../ledger/service.js'
import { enqueueMail } from '../mail/outbox.js'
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

  const [warning] = await tx
    .select()
    .from(inactivityWarnings)
    .where(and(eq(inactivityWarnings.householdId, householdId), eq(inactivityWarnings.stage, due.stage)))
  if (warning?.deliveredAt) {
    // Only the last warning counts: after a long failure of the server, an early one may be the only
    // one, and nobody could have reacted to it.
    const isAnnounced = due.stage === FINAL_STAGE && warning.deliveredAt.getTime() + NOTICE_PERIOD <= time.getTime()
    if (!isAnnounced || endOfPeriod > time) return false
    await deleteHousehold(tx, householdId)
    return true
  }

  if (warning) {
    if (warning.queuedAt.getTime() + REPEATED_AFTER > time.getTime() || (await isWaiting(tx, warning.id))) return false
    await dropWarnings(tx, [warning.id])
  }
  const recipients = findRecipients(people, todayIn(locked.timezone, time))
  // Somebody has an account but no confirmed address: without a warning, the household stays.
  if (recipients.length === 0) return false
  const [created] = await tx
    .insert(inactivityWarnings)
    .values({ householdId, stage: due.stage, queuedAt: time })
    .returning({ id: inactivityWarnings.id })
  const earliest = new Date(Math.max(endOfPeriod.getTime(), time.getTime() + NOTICE_PERIOD))
  const mail = inactivityMail(config, {
    householdName: locked.name,
    deletedOn: todayIn(locked.timezone, earliest),
    hasOpenBalances: [...(await loadBalances(tx, householdId)).values()].some((balance) => balance !== 0),
  })
  for (const to of recipients) {
    await enqueueMail(tx, { to, ...mail, priority: 'notice', inactivityWarningId: created!.id })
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
function findRecipients(people: Person[], today: string): string[] {
  const active = people.filter(({ member }) => memberStatus(member, today) === 'active')
  if (active.length > 0) return addressesOf(active)
  const admins = people.filter(({ member }) => member.role === 'admin')
  const lastDay = admins.map(({ member }) => member.leftOn ?? '').sort().at(-1)
  const lastAdmins = addressesOf(admins.filter(({ member }) => member.leftOn === lastDay))
  return lastAdmins.length > 0 ? lastAdmins : addressesOf(people)
}

const addressesOf = (people: Person[]) => [
  ...new Set(people.flatMap(({ email, emailVerifiedAt }) => (email && emailVerifiedAt ? [email] : []))),
]

/** Its warnings and their waiting mails go with it. */
async function deleteHousehold(tx: Tx, householdId: string): Promise<void> {
  const warnings = await tx
    .select({ id: inactivityWarnings.id })
    .from(inactivityWarnings)
    .where(eq(inactivityWarnings.householdId, householdId))
  await dropWarnings(tx, warnings.map((warning) => warning.id))
  await tx.delete(households).where(eq(households.id, householdId))
}

async function isWaiting(tx: Tx, warningId: string): Promise<boolean> {
  const waiting = and(
    eq(emailOutbox.inactivityWarningId, warningId),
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
    await dropWarnings(tx, outdated.map((warning) => warning.id))
  })
}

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
