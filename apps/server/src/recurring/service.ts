import { dueDates, nextDueDate, resolveSplit, type Split } from '@wg-app/money'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { entries, households, memberships, recurringExpenses } from '../db/schema.js'
import { AppError, loggable, notFound } from '../errors.js'
import { currentHousehold, isMemberOn, lockHousehold, withHouseholdAsSystem, type Membership } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { createExpense, lockForWriting } from '../ledger/service.js'

type Template = typeof recurringExpenses.$inferSelect
type PausedReason = NonNullable<Template['pausedReason']>
export type TemplateContent = Pick<
  Template,
  'description' | 'amount' | 'payerId' | 'split' | 'rhythm' | 'startOn' | 'endOn'
>

/**
 * Books everything that is due in all households, including what was missed while the server was
 * down, and returns the number of new entries. May run in parallel.
 */
export async function bookDueExpenses(deps: Pick<AppDeps, 'db' | 'now'>, signal?: AbortSignal): Promise<number> {
  const candidates = await deps.db
    .select({ template: recurringExpenses, timezone: households.timezone })
    .from(recurringExpenses)
    .innerJoin(households, eq(households.id, recurringExpenses.householdId))
    .where(isNull(recurringExpenses.pausedReason))
  let booked = 0
  for (const { template, timezone } of candidates) {
    if (signal?.aborted) break
    const { id, householdId } = template
    try {
      if (openDates(template, todayIn(timezone, deps.now())).length === 0) continue
      booked += await withHouseholdAsSystem(deps, householdId, async (tx) => {
        const household = await lockHousehold(tx, householdId)
        // Read again under the lock: a parallel run or a member may have been faster.
        const current = await findTemplate(tx, id)
        if (!current || current.pausedReason) return 0
        const now = deps.now()
        return bookOpenDates(tx, current, todayIn(household.timezone, now), now)
      })
    } catch (error) {
      console.error(`Recurring expense ${id} failed:`, loggable(error))
    }
  }
  return booked
}

// Everything below runs inside of withHousehold.

export async function listTemplates(tx: Tx) {
  const templates = await tx
    .select()
    .from(recurringExpenses)
    .where(eq(recurringExpenses.householdId, currentHousehold))
    .orderBy(asc(recurringExpenses.description), asc(recurringExpenses.id))
  return templates.map(view)
}

/** A start in the past books the missed dates at once. */
export async function createTemplate(tx: Tx, me: Membership, content: TemplateContent, now: Date) {
  const household = await lockForWriting(tx, me.id, now)
  const today = todayIn(household.timezone, now)
  assertStart(content.startOn, today)
  const draft = { ...content, lastBookedOn: null }
  const members = await loadMembers(tx)
  assertContent(draft, members)
  assertBookable(draft, members)
  const [template] = await tx
    .insert(recurringExpenses)
    .values({ ...content, householdId: household.id, createdBy: me.id })
    .returning()
  if (!template) throw new Error('recurring expense was not created')
  await bookOpenDates(tx, template, today, now)
  return view(await getTemplate(tx, template.id))
}

/** Concerns only dates that are not booked yet. A paused template stays paused until it is resumed. */
export async function updateTemplate(tx: Tx, me: Membership, id: string, changes: Partial<TemplateContent>, now: Date) {
  const household = await lockForWriting(tx, me.id, now)
  const today = todayIn(household.timezone, now)
  const before = await getTemplate(tx, id)
  if (changes.startOn && changes.startOn !== before.startOn) assertStart(changes.startOn, today)
  const after = { ...before, ...changes }
  const members = await loadMembers(tx)
  assertContent(after, members)
  // Other changes must not fail because somebody is about to leave; the template then pauses.
  if (!after.pausedReason && (changes.payerId || changes.split)) assertBookable(after, members)
  await tx.update(recurringExpenses).set(changes).where(isTemplate(id))
  if (!after.pausedReason) await bookOpenDates(tx, after, today, now)
  return view(await getTemplate(tx, id))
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

/** Ends a pause and books the dates since then, or with `skipMissed` only those from today on. */
export async function resumeTemplate(tx: Tx, me: Membership, id: string, skipMissed: boolean, now: Date) {
  const household = await lockForWriting(tx, me.id, now)
  const today = todayIn(household.timezone, now)
  const paused = await getTemplate(tx, id)
  if (!paused.pausedReason) return view(paused)

  const resumed = { ...paused, pausedReason: null }
  if (skipMissed) {
    const yesterday = dayBefore(today)
    if (paused.lastBookedOn === null || paused.lastBookedOn < yesterday) resumed.lastBookedOn = yesterday
  }
  assertBookable(resumed, await loadMembers(tx))
  const { pausedReason, lastBookedOn } = resumed
  await tx.update(recurringExpenses).set({ pausedReason, lastBookedOn }).where(isTemplate(id))
  await bookOpenDates(tx, resumed, today, now)
  return view(await getTemplate(tx, id))
}

/** Books in order up to the first date that is not possible, and pauses there. Needs the lock on the household. */
async function bookOpenDates(tx: Tx, template: Template, today: string, now: Date): Promise<number> {
  const dates = openDates(template, today)
  if (dates.length === 0) return 0
  const members = await loadMembers(tx)
  const { id, description, amount, payerId } = template
  let { lastBookedOn } = template
  let pausedReason: PausedReason | null = null
  let booked = 0
  for (const date of dates) {
    pausedReason = findProblem(template, members, date)
    if (pausedReason) break
    const split = splitOn(template.split, members, date)
    const recurrence = { recurringId: id, recurringDueOn: date }
    await createExpense(tx, { id: randomUUID(), date, description, amount, payerId, split, ...recurrence }, null, now)
    lastBookedOn = date
    booked++
  }
  await tx.update(recurringExpenses).set({ lastBookedOn, pausedReason }).where(isTemplate(id))
  return booked
}

type Schedule = Pick<Template, 'rhythm' | 'startOn' | 'endOn' | 'lastBookedOn'>

/** Due dates up to today that are not booked yet. */
function openDates({ rhythm, startOn, endOn, lastBookedOn }: Schedule, today: string): string[] {
  return dueDates(rhythm, startOn, lastBookedOn, endOn !== null && endOn < today ? endOn : today)
}

/** The first date that is not booked yet, or null after the end. */
function nextOpenDate({ rhythm, startOn, endOn, lastBookedOn }: Schedule): string | null {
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
  const isForAll = split.mode === 'equal' && split.memberIds === 'all'
  if (!isForAll) resolveSplit(amount, split as Split)
}

const problemMessages: Record<PausedReason, string> = {
  PAYER_LEFT: 'Die zahlende Person wohnt am nächsten Termin nicht in der WG.',
  SPLIT_INVALID: 'Nicht alle Beteiligten wohnen am nächsten Termin in der WG.',
}

/** The next date that is not booked yet can be booked, as far as known today. */
function assertBookable(template: Schedule & Pick<Template, 'payerId' | 'split'>, members: Members): void {
  const next = nextOpenDate(template)
  const problem = next && findProblem(template, members, next)
  if (problem) throw new AppError(409, problem, problemMessages[problem])
}

const isTemplate = (id: string) =>
  and(eq(recurringExpenses.householdId, currentHousehold), eq(recurringExpenses.id, id))

async function findTemplate(tx: Tx, id: string): Promise<Template | undefined> {
  const [template] = await tx.select().from(recurringExpenses).where(isTemplate(id))
  return template
}

async function getTemplate(tx: Tx, id: string): Promise<Template> {
  const template = await findTemplate(tx, id)
  if (!template) throw notFound()
  return template
}

const view = ({ householdId: _, lastBookedOn, ...template }: Template) => ({
  ...template,
  nextDueOn: nextOpenDate({ ...template, lastBookedOn }),
})

function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}
