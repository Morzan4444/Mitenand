import { dueDates, nextDueDate, resolveSplit, type Split } from '@wg-app/money'
import { and, asc, eq, isNull, lt, or } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { entries, households, memberships, recurringExpenses, recurringRequests } from '../db/schema.js'
import { AppError, loggable, notFound } from '../errors.js'
import { assertBelow } from '../households/service.js'
import { currentHousehold, isMemberOn, lockHousehold, withHouseholdAsSystem, type Membership } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { dropOldRequests } from '../households/requests.js'
import { bookRecurring } from '../ledger/entries.js'
import { lockForWriting, roomForEntries, sorted } from '../ledger/rules.js'

type Template = typeof recurringExpenses.$inferSelect
type PausedReason = NonNullable<Template['pausedReason']>
export type TemplateContent = Pick<
  Template,
  'description' | 'amount' | 'payerId' | 'split' | 'rhythm' | 'startOn' | 'endOn'
>
/** From the configuration; 0 switches one off. */
interface Limits {
  LIMIT_ENTRIES_PER_HOUSEHOLD: number
  LIMIT_TEMPLATES_PER_HOUSEHOLD: number
}

/**
 * Books everything that is due in all households, including what was missed while the server was
 * down, and returns the number of new entries. May run in parallel.
 */
export async function bookDueExpenses(deps: Pick<AppDeps, 'config' | 'db' | 'now'>, signal?: AbortSignal): Promise<number> {
  // Templates past their end are left out as soon as bookOpenDates has marked them as finished.
  const { pausedReason, endOn, lastBookedOn } = recurringExpenses
  const candidates = await deps.db
    .select({ template: recurringExpenses, timezone: households.timezone })
    .from(recurringExpenses)
    .innerJoin(households, eq(households.id, recurringExpenses.householdId))
    .where(and(isNull(pausedReason), or(isNull(endOn), isNull(lastBookedOn), lt(lastBookedOn, endOn))))
  let booked = 0
  for (const { template, timezone } of candidates) {
    if (signal?.aborted) break
    const { id, householdId } = template
    try {
      const day = todayIn(timezone, deps.now())
      if (openDates(template, day).length === 0 && !hasEnded(template, day)) continue
      booked += await withHouseholdAsSystem(deps, householdId, async (tx) => {
        const household = await lockHousehold(tx, householdId)
        // Read again under the lock: a parallel run or a member may have been faster.
        const current = await findTemplate(tx, id)
        if (!current || current.pausedReason) return 0
        const now = deps.now()
        const limit = deps.config.LIMIT_ENTRIES_PER_HOUSEHOLD
        const result = await bookOpenDates(tx, current, todayIn(household.timezone, now), limit, now)
        await save(tx, result.template)
        return result.booked
      })
    } catch (error) {
      console.error(`Recurring expense ${id} failed:`, loggable(error))
    }
  }
  return booked
}

// Everything below runs inside of withHousehold.

export const listTemplates = async (tx: Tx) => (await loadTemplates(tx)).map(view)

/**
 * A start in the past books the missed dates at once. Repeating the call with the same id and content
 * returns the existing template in its present state, or 404 if it was deleted since.
 */
export async function createTemplate(
  tx: Tx,
  me: Membership,
  { id, ...input }: TemplateContent & { id: string },
  limits: Limits,
  now: Date,
): Promise<{ template: ReturnType<typeof view>; created: boolean }> {
  const household = await lockForWriting(tx, me.id, now)
  const content = { ...input, split: isForAll(input.split) ? input.split : sorted(input.split) }
  const contentHash = hashContent(content)
  const [request] = await tx
    .select()
    .from(recurringRequests)
    .where(and(eq(recurringRequests.householdId, currentHousehold), eq(recurringRequests.id, id)))
  if (request) {
    if (request.contentHash !== contentHash) {
      throw new AppError(409, 'ID_IN_USE', 'Unter dieser ID gibt es bereits eine andere wiederkehrende Ausgabe.')
    }
    return { template: view(await getTemplate(tx, id)), created: false }
  }

  const count = await tx.$count(recurringExpenses, eq(recurringExpenses.householdId, currentHousehold))
  const message = 'Diese WG hat die höchste Zahl von wiederkehrenden Ausgaben erreicht.'
  assertBelow(limits.LIMIT_TEMPLATES_PER_HOUSEHOLD, count, message)
  const entryLimit = limits.LIMIT_ENTRIES_PER_HOUSEHOLD
  const today = todayIn(household.timezone, now)
  assertStart(content.startOn, today)
  const draft = { ...content, lastBookedOn: null, missedOn: [] }
  const members = await loadMembers(tx)
  assertContent(draft, members)
  assertBookable(draft, members)
  await assertRoom(tx, draft, today, entryLimit)
  const [template] = await tx
    .insert(recurringExpenses)
    .values({ ...content, id, householdId: household.id, createdBy: me.id })
    .returning()
  if (!template) throw new Error('recurring expense was not created')
  await dropOldRequests(tx, recurringRequests, recurringExpenses, limits.LIMIT_TEMPLATES_PER_HOUSEHOLD)
  await tx.insert(recurringRequests).values({ householdId: household.id, id, contentHash, createdAt: now })
  const booked = await bookOpenDates(tx, template, today, entryLimit, now)
  return { template: view(await save(tx, booked.template)), created: true }
}

/** Does not depend on the order in which the properties were written. */
function hashContent(content: TemplateContent): string {
  const sortKeys = (_key: string, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value
  return createHash('sha256').update(JSON.stringify(content, sortKeys)).digest('hex')
}

/**
 * Never adds dates in the past: what is due by now is booked with the old content first, and a new
 * schedule counts from today on. The new content applies to due dates only where the old one was not
 * possible, for example because the payer left. A paused template stays paused until it is resumed.
 */
export async function updateTemplate(
  tx: Tx,
  me: Membership,
  id: string,
  changes: Partial<TemplateContent>,
  { LIMIT_ENTRIES_PER_HOUSEHOLD: limit }: Limits,
  now: Date,
) {
  const household = await lockForWriting(tx, me.id, now)
  const today = todayIn(household.timezone, now)
  let before = await getTemplate(tx, id)
  const isActive = before.pausedReason === null
  if (changes.startOn && changes.startOn !== before.startOn) assertStart(changes.startOn, today)
  const members = await loadMembers(tx)
  assertContent({ ...before, ...changes }, members)
  if (!isActive) return view(await save(tx, applyChanges(before, changes, today)))

  before = (await bookOpenDates(tx, before, today, limit, now)).template
  const after = { ...applyChanges(before, changes, today), pausedReason: null }
  // Other changes must not fail because somebody is about to leave; the template then pauses.
  if (changes.payerId || changes.split) assertBookable(after, members)
  return view(await save(tx, (await bookOpenDates(tx, after, today, limit, now)).template))
}

function applyChanges(before: Template, changes: Partial<TemplateContent>, today: string): Template {
  const after = { ...before, ...changes }
  const schedule = ({ rhythm, startOn, endOn }: Template) => ({ rhythm, startOn, endOn })
  if (isDeepStrictEqual(schedule(before), schedule(after))) return after
  const missedOn = openDates(before, today)
  // Nothing has ever been due: the start may still move back and bring dates to be booked.
  if (before.lastBookedOn === null && missedOn.length === 0) return after
  return { ...after, missedOn, lastBookedOn: latest(before.lastBookedOn, dayBefore(today), missedOn.at(-1)) }
}

/** Booked entries stay and then look like any other entry. */
export async function deleteTemplate(tx: Tx, me: Membership, id: string, now: Date): Promise<void> {
  await lockForWriting(tx, me.id, now)
  await tx
    .update(entries)
    .set({ recurringId: null, recurringDueOn: null })
    .where(and(eq(entries.householdId, currentHousehold), eq(entries.recurringId, id)))
  const { rowCount } = await tx.delete(recurringExpenses).where(isTemplate(id))
  if (!rowCount) throw notFound()
}

/**
 * Ends a pause and books the dates since then, or with `skipMissed` only those from today on. If there
 * was no room, it leaves out the one of today as well: otherwise it could not go on today.
 */
export async function resumeTemplate(
  tx: Tx,
  me: Membership,
  id: string,
  skipMissed: boolean,
  { LIMIT_ENTRIES_PER_HOUSEHOLD: limit }: Limits,
  now: Date,
) {
  const household = await lockForWriting(tx, me.id, now)
  const today = todayIn(household.timezone, now)
  const paused = await getTemplate(tx, id)
  if (!paused.pausedReason) return view(paused)

  const resumed = { ...paused, pausedReason: null }
  if (skipMissed) {
    const lastSkipped = paused.pausedReason === 'ENTRY_LIMIT' ? today : dayBefore(today)
    resumed.missedOn = paused.missedOn.filter((date) => date > lastSkipped)
    resumed.lastBookedOn = latest(paused.lastBookedOn, lastSkipped)
  }
  assertBookable(resumed, await loadMembers(tx))
  await assertRoom(tx, resumed, today, limit)
  return view(await save(tx, (await bookOpenDates(tx, resumed, today, limit, now)).template))
}

/**
 * Before the settlement of `leaving` is closed, everything due must be booked: afterwards the others
 * would pay that person's share. The limit for expenses does not count for the dates on which they
 * lived here, not even if it has paused the template already. Needs the lock on the household.
 */
export async function bookBeforeClosing(
  tx: Tx,
  leaving: Membership & { leftOn: string },
  today: string,
  limit: number,
  now: Date,
): Promise<void> {
  const blocking = []
  for (let template of await loadTemplates(tx)) {
    const { id, description, payerId, split } = template
    const concerned = isForAll(split) || [payerId, ...chosenMembers(split)].includes(leaving.id)
    const canBook = () => template.pausedReason === null || template.pausedReason === 'ENTRY_LIMIT'
    if (concerned && canBook()) {
      template = (await bookOpenDates(tx, template, leaving.leftOn, limit, now, 'settling')).template
    }
    if (canBook()) template = (await bookOpenDates(tx, template, today, limit, now)).template
    await save(tx, template)
    // Whatever is still open now belongs to a paused template.
    if (concerned && openDates(template, today).some((date) => isMemberOn(leaving, date))) {
      blocking.push({ id, description })
    }
  }
  if (blocking.length > 0) {
    const message = 'Pausierte wiederkehrende Ausgaben mit dieser Person haben noch offene Termine.'
    throw new AppError(409, 'RECURRING_OPEN', message, undefined, { templates: blocking })
  }
}

/**
 * Books in order up to the first date that is not possible, and pauses there, as it does when the
 * household has no room for more: nothing may be left out without anybody noticing. Returns the template
 * as it stands then, still to be saved. Needs the lock on the household.
 */
async function bookOpenDates(
  tx: Tx,
  template: Template,
  today: string,
  limit: number,
  now: Date,
  purpose: 'expense' | 'settling' = 'expense',
) {
  const dates = openDates(template, today)
  const members = await loadMembers(tx)
  const room = dates.length > 0 ? await roomForEntries(tx, limit, purpose) : 0
  let { lastBookedOn } = template
  let pausedReason: PausedReason | null = null
  const due = []
  for (const date of dates) {
    pausedReason = findProblem(template, members, date) ?? (due.length < room ? null : 'ENTRY_LIMIT')
    if (pausedReason) break
    due.push({ date, split: splitOn(template.split, members, date) })
    lastBookedOn = latest(lastBookedOn, date)
  }
  await bookRecurring(tx, template, due, now)
  // Marks it as finished, so that bookDueExpenses need not look at it again.
  if (!pausedReason && hasEnded(template, today)) lastBookedOn = latest(lastBookedOn, template.endOn)
  // The missed dates come first in `dates`.
  const missedOn = template.missedOn.slice(due.length)
  return { template: { ...template, lastBookedOn, missedOn, pausedReason }, booked: due.length }
}

type Schedule = Pick<Template, 'rhythm' | 'startOn' | 'endOn' | 'lastBookedOn' | 'missedOn'>

const hasEnded = ({ endOn }: Schedule, today: string) => endOn !== null && endOn < today

/** Due dates up to today that are not booked yet, in order. */
function openDates({ rhythm, startOn, endOn, lastBookedOn, missedOn }: Schedule, today: string): string[] {
  return [...missedOn, ...dueDates(rhythm, startOn, lastBookedOn, endOn !== null && endOn < today ? endOn : today)]
}

/** The first date that is not booked yet, or null after the end. */
function nextOpenDate({ rhythm, startOn, endOn, lastBookedOn, missedOn }: Schedule): string | null {
  if (missedOn[0]) return missedOn[0]
  const next = nextDueDate(rhythm, startOn, lastBookedOn)
  return endOn !== null && next > endOn ? null : next
}

type Members = Map<string, Membership>

async function loadMembers(tx: Tx): Promise<Members> {
  const rows = await tx.select().from(memberships).where(eq(memberships.householdId, currentHousehold))
  return new Map(rows.map((m) => [m.id, m]))
}

/** Closed settlements stay as they are, even for dates on which the person still lived there. */
const canTakePart = (m: Membership | undefined, date: string) => m !== undefined && !m.closedAt && isMemberOn(m, date)

function findProblem({ payerId, split }: Pick<Template, 'payerId' | 'split'>, members: Members, date: string) {
  if (!canTakePart(members.get(payerId), date)) return 'PAYER_LEFT'
  if (!chosenMembers(split).every((id) => canTakePart(members.get(id), date))) return 'SPLIT_INVALID'
  return null
}

const isForAll = (split: Template['split']): split is Exclude<Template['split'], Split> =>
  split.mode === 'equal' && split.memberIds === 'all'

/** The people named in the split; none for 'all'. */
function chosenMembers(split: Template['split']): string[] {
  switch (split.mode) {
    case 'equal':
      return split.memberIds === 'all' ? [] : split.memberIds
    case 'weights':
      return split.weights.map((w) => w.memberId)
    case 'exact':
      return split.shares.map((s) => s.memberId)
  }
}

function splitOn(split: Template['split'], members: Members, date: string): Split {
  if (split.mode !== 'equal') return split
  if (split.memberIds !== 'all') return { mode: 'equal', memberIds: split.memberIds }
  const present = [...members.values()].filter((m) => canTakePart(m, date))
  return { mode: 'equal', memberIds: present.map((m) => m.id) }
}

function assertStart(startOn: string, today: string): void {
  // As a mere limit for comparisons, 29 February needs no special treatment.
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`
  if (startOn < yearAgo) {
    throw new AppError(400, 'START_TOO_FAR_BACK', 'Der Start darf höchstens ein Jahr zurückliegen.')
  }
}

/** What must hold for every template, whoever lives in the household at the moment. */
function assertContent({ amount, payerId, split, startOn, endOn }: TemplateContent, members: Members): void {
  if (endOn !== null && endOn < startOn) {
    throw new AppError(400, 'END_BEFORE_START', 'Das Ende liegt vor dem Start.')
  }
  if (![payerId, ...chosenMembers(split)].every((id) => members.has(id))) {
    throw new AppError(400, 'UNKNOWN_MEMBER', 'Mindestens eine Person gehört nicht zu dieser WG.')
  }
  if (!isForAll(split)) resolveSplit(amount, split)
}

const problemMessages: Record<PausedReason, string> = {
  PAYER_LEFT: 'Die zahlende Person wohnt am nächsten Termin nicht in der WG.',
  SPLIT_INVALID: 'Nicht alle Beteiligten wohnen am nächsten Termin in der WG.',
  ENTRY_LIMIT: 'Diese WG hat die höchste Zahl von Buchungen erreicht.',
}

/** The next date that is not booked yet can be booked, as far as known today. */
function assertBookable(template: Schedule & Pick<Template, 'payerId' | 'split'>, members: Members): void {
  const next = nextOpenDate(template)
  const problem = next && findProblem(template, members, next)
  if (problem) throw new AppError(409, problem, problemMessages[problem])
}

/** What is due by now can be booked, at least the first date. */
async function assertRoom(tx: Tx, template: Schedule, today: string, limit: number): Promise<void> {
  const next = nextOpenDate(template)
  if (next && next <= today && (await roomForEntries(tx, limit, 'expense')) === 0) {
    throw new AppError(409, 'ENTRY_LIMIT', problemMessages.ENTRY_LIMIT)
  }
}

const isTemplate = (id: string) =>
  and(eq(recurringExpenses.householdId, currentHousehold), eq(recurringExpenses.id, id))

const loadTemplates = (tx: Tx) =>
  tx
    .select()
    .from(recurringExpenses)
    .where(eq(recurringExpenses.householdId, currentHousehold))
    .orderBy(asc(recurringExpenses.description), asc(recurringExpenses.id))

async function findTemplate(tx: Tx, id: string): Promise<Template | undefined> {
  const [template] = await tx.select().from(recurringExpenses).where(isTemplate(id))
  return template
}

async function getTemplate(tx: Tx, id: string): Promise<Template> {
  const template = await findTemplate(tx, id)
  if (!template) throw notFound()
  return template
}

async function save(tx: Tx, template: Template): Promise<Template> {
  const { id, householdId: _, createdBy: __, ...columns } = template
  await tx.update(recurringExpenses).set(columns).where(isTemplate(id))
  return template
}

const view = ({ householdId: _, lastBookedOn, missedOn, ...template }: Template) => ({
  ...template,
  nextDueOn: nextOpenDate({ ...template, lastBookedOn, missedOn }),
})

function latest(...days: (string | null | undefined)[]): string | null {
  return days.reduce<string | null>((max, day) => (day && (max === null || day > max) ? day : max), null)
}

function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}
