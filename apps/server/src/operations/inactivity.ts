import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { emailOutbox, households, inactivityWarnings, jobRuns, memberships, users } from '../db/schema.js'
import { loggable } from '../errors.js'
import { memberStatus } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { loadBalances } from '../ledger/balances.js'
import { enqueueMail, isQueueFull } from '../mail/outbox.js'
import { inactivityMail } from './mails.js'
import { DAY } from '../units.js'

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
/** After this time, a warning that could not be delivered is replaced by a new one. */
const REPEATED_AFTER = 7 * DAY
/**
 * After this time since the first attempt, the deletion no longer waits for a person whom no mail has
 * reached, provided that somebody else was warned. That is about eight mails with eight attempts each:
 * enough for a full mailbox or a long holiday of a mail server, but an address that is gone does not
 * keep the data for ever.
 */
const LONGEST_WAIT = 60 * DAY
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

  const balances = await loadBalances(tx, householdId)
  const recipients = findRecipients(people, balances, todayIn(locked.timezone, time))
  const warnings = await tx
    .select()
    .from(inactivityWarnings)
    .where(and(eq(inactivityWarnings.householdId, householdId), eq(inactivityWarnings.stage, due.stage)))
  const warningOf = new Map(warnings.map((warning) => [warning.userId, warning]))
  const waiting = await findWaiting(tx, idsOf(warnings))

  const deliveredAt = ({ userId }: Recipient) => warningOf.get(userId)?.deliveredAt
  const isTold = (person: Recipient) => deliveredAt(person) != null
  const isAnybodyTold = recipients.some(isTold)
  /** Never for the last one: without any delivered warning, nothing is deleted. */
  const isGivenUp = (person: Recipient) => {
    const warning = warningOf.get(person.userId)
    if (!warning || warning.deliveredAt || waiting.has(warning.id)) return false
    return isAnybodyTold && warning.firstQueuedAt.getTime() + LONGEST_WAIT <= time.getTime()
  }
  // One of the residents or last admins is enough, because they speak for the household. Whoever has
  // an open balance loses money and must know it themselves: the others may prefer to keep quiet.
  const speakers = recipients.filter((person) => person.isSpeaker)
  const isUntold = (person: Recipient) =>
    !isTold(person) && !isGivenUp(person) && (person.hasOpenBalance || !speakers.some(isTold))
  const untold = recipients.filter(isUntold)

  if (untold.length === 0) {
    // Only the last warning counts: after a long failure of the server, an early one may be the only
    // one, and nobody could have reacted to it.
    if (due.stage !== FINAL_STAGE || endOfPeriod > time || !isAnybodyTold) return false
    const hadTime = (person: Recipient) => (deliveredAt(person)?.getTime() ?? Infinity) + NOTICE_PERIOD <= time.getTime()
    const isAnnounced =
      recipients.some(hadTime) &&
      (speakers.some(hadTime) || speakers.every(isGivenUp)) &&
      recipients.every((person) => !person.hasOpenBalance || hadTime(person) || isGivenUp(person))
    if (!isAnnounced) return false
    await deleteHousehold(tx, householdId)
    return true
  }

  const toWarn = untold.filter(({ userId }) => {
    const warning = warningOf.get(userId)
    return !warning || (!waiting.has(warning.id) && warning.queuedAt.getTime() + REPEATED_AFTER <= time.getTime())
  })
  if (toWarn.length === 0) return false
  // It would only wait there and announce a day that is too early by then. The next run tries again.
  if (await isQueueFull(tx, config, 'notice')) return false
  await dropWarnings(tx, toWarn.flatMap(({ userId }) => warningOf.get(userId)?.id ?? []))
  const earliest = new Date(Math.max(endOfPeriod.getTime(), time.getTime() + NOTICE_PERIOD))
  const content = {
    householdId,
    householdName: locked.name,
    currency: locked.currency,
    deletedOn: todayIn(locked.timezone, earliest),
    hasOpenBalances: [...balances.values()].some((balance) => balance !== 0),
  }
  for (const { userId, email, mayOpen, balance } of toWarn) {
    const firstQueuedAt = warningOf.get(userId)?.firstQueuedAt ?? time
    const [warning] = await tx
      .insert(inactivityWarnings)
      .values({ householdId, stage: due.stage, userId, queuedAt: time, firstQueuedAt })
      .returning({ id: inactivityWarnings.id })
    const mail = inactivityMail(config, { ...content, mayOpen, balance })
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

interface Recipient {
  userId: string
  email: string
  mayOpen: boolean
  /** One of those who live there or were the last to look after the household. */
  isSpeaker: boolean
  hasOpenBalance: boolean
  /** Of all their stays together. */
  balance: number
}

/**
 * Whoever lives there; if everybody has moved out, the admins who left last, or else all others. And
 * always everybody with an open balance, also after moving out. Only people with a confirmed address:
 * nobody at all if there are none, and then the household stays.
 */
function findRecipients(people: Person[], balances: Map<string, number>, today: string): Recipient[] {
  const reachable = people.filter(({ email, emailVerifiedAt }) => email && emailVerifiedAt)
  const isActive = ({ member }: Person) => memberStatus(member, today) === 'active'
  const isAdmin = ({ member }: Person) => member.role === 'admin'
  const lastDay = people.filter(isAdmin).map(({ member }) => member.leftOn ?? '').sort().at(-1)
  const lastAdmins = reachable.filter((person) => isAdmin(person) && person.member.leftOn === lastDay)
  const speakers = people.some(isActive) ? reachable.filter(isActive) : lastAdmins.length > 0 ? lastAdmins : reachable

  // Somebody who came back has several memberships.
  return [...Map.groupBy(reachable, ({ member }) => member.userId)]
    .map(([userId, own]) => {
      const amounts = own.map(({ member }) => balances.get(member.id) ?? 0)
      return {
        userId,
        email: own[0]!.email!,
        mayOpen: own.some(({ member }) => member.closedAt === null),
        isSpeaker: own.some((person) => speakers.includes(person)),
        hasOpenBalance: amounts.some((amount) => amount !== 0),
        balance: amounts.reduce((sum, amount) => sum + amount, 0),
      }
    })
    .filter((person) => person.isSpeaker || person.hasOpenBalance)
}

/** Needs the lock on the household. Its warnings and their waiting mails go with it. */
export async function deleteHousehold(tx: Tx, householdId: string): Promise<void> {
  const warnings = await tx
    .select({ id: inactivityWarnings.id })
    .from(inactivityWarnings)
    .where(eq(inactivityWarnings.householdId, householdId))
  await dropWarnings(tx, idsOf(warnings))
  await tx.delete(households).where(eq(households.id, householdId))
}

/** Those of the warnings whose mails are still to be sent. */
async function findWaiting(tx: Tx, warningIds: string[]): Promise<Set<string | null>> {
  const { inactivityWarningId: id, sentAt, text } = emailOutbox
  const rows = await tx.select({ id }).from(emailOutbox).where(and(inArray(id, warningIds), isNull(sentAt), isNotNull(text)))
  return new Set(rows.map((row) => row.id))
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
