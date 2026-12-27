import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { resolveSplit, type Share, type Split } from '@wg-app/money'
import { and, asc, eq } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { entries, entryHistory, entryShares, type EntryContent } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import {
  adminRequired,
  currentHousehold,
  memberStatus,
  movedOut,
  type MemberStatus,
  type Membership,
} from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { deleteReceiptsOf, type StoredFile } from '../receipts/store.js'
import { assertReadable } from '../validation.js'
import { loadBalances } from './balances.js'
import {
  assertParticipants,
  assertRoom,
  assertRoomToSettle,
  assertUnlocked,
  findMembers,
  lockForWriting,
  participants,
  sorted,
} from './rules.js'
import { contentOf, findEntry, getEntry, showEntry, type EntryRow, type StoredEntry } from './views.js'

// Everything here runs inside of withHousehold.

/** A statement can hold about 65,000 values, and every participant needs four. */
const BOOK_AT_ONCE = 500
/** The history of an entry is always shown as a whole, so it must not grow without end. */
const MAX_CHANGES = 200

export interface ExpenseContent {
  date: string
  description: string
  amount: number
  payerId: string
  split: Split
}
export interface PaymentContent {
  date: string
  description: string
  amount: number
  payerId: string
  toId: string
}
export interface WriteOff {
  id: string
  /** Whose debt or credit it is. The shares of the others make up for it. */
  memberId: string
  direction: 'debt' | 'credit'
  amount: number
  split: Split
}

/** Without a date, it is today in the time zone of the household. */
type Undated<T extends { date: string }> = Omit<T, 'date'> & { date?: string | undefined }
type New<T extends { date: string }> = Undated<T> & { id: string }

type Draft = Undated<EntryContent> & { kind: EntryRow['kind'] }

/**
 * Books an expense, if `limit` leaves room. Repeating the call with the same id and content returns
 * the existing entry in its present state.
 */
export function createExpense(tx: Tx, input: New<ExpenseContent>, actorId: string, limit: number, now: Date) {
  return createEntry(tx, input.id, expenseDraft(input), actorId, now, limit)
}

/**
 * Books what a recurring expense has due, all at once, because the household is locked meanwhile.
 * Everybody involved must be able to take part on their date; that is up to the caller. No sign of
 * activity, because nobody did it.
 */
export async function bookRecurring(
  tx: Tx,
  { id: recurringId, householdId, description, amount, payerId }: Omit<ExpenseContent, 'date' | 'split'> & { id: string; householdId: string },
  due: Pick<ExpenseContent, 'date' | 'split'>[],
  now: Date,
): Promise<void> {
  for (let i = 0; i < due.length; i += BOOK_AT_ONCE) {
    const drafts = due.slice(i, i + BOOK_AT_ONCE).map(({ date, split }) => {
      const { shares, ...columns } = expenseDraft({ description, amount, payerId, split })
      const id = randomUUID()
      const row = { ...columns, id, householdId, date, recurringId, recurringDueOn: date, createdBy: null, createdAt: now }
      return { row, shares: shares.map((share) => ({ ...share, householdId, entryId: id })) }
    })
    await tx.insert(entries).values(drafts.map(({ row }) => row))
    await tx.insert(entryShares).values(drafts.flatMap(({ shares }) => shares))
  }
}

/** Like `createExpense`, for money that one member gave another. */
export function createPayment(tx: Tx, input: New<PaymentContent>, actorId: string, limit: number, now: Date) {
  return createEntry(tx, input.id, paymentDraft(input), actorId, now, limit)
}

/**
 * For payments that people report themselves: whoever moved out may only do so for payments of their
 * own. `status` is the one of `me`.
 */
export async function reportPayment(
  tx: Tx,
  me: Membership,
  status: MemberStatus,
  input: New<PaymentContent>,
  limit: number,
  now: Date,
) {
  if (status !== 'active') {
    const involved = await findMembers(tx, [input.payerId, input.toId])
    if (!involved.some((m) => m.userId === me.userId)) throw movedOut()
  }
  return createPayment(tx, input, me.id, limit, now)
}

/** Like `createExpense`. Who may do it is up to the caller; the state of the member is checked here. */
export function createWriteOff(tx: Tx, input: WriteOff, actorId: string, limit: number, now: Date) {
  const { id, memberId, direction, amount, split } = input
  const shares = resolveSplit(amount, split)
  const draft = { date: undefined, description: '', amount, payerId: memberId, toId: null, direction, shares }
  return createEntry(tx, id, { ...draft, kind: 'writeOff', split: sorted(split) }, actorId, now, limit)
}

async function createEntry(
  tx: Tx,
  id: string,
  { kind, ...draft }: Draft,
  actorId: string,
  now: Date,
  limit: number,
): Promise<{ entry: StoredEntry; created: boolean }> {
  const household = await lockForWriting(tx, actorId, now)
  const existing = await findEntry(tx, id)
  if (existing) {
    const original = await originalContent(tx, existing)
    // A repeated request without a date may arrive on the next day.
    const repeated = { ...draft, date: draft.date ?? original.date }
    if (existing.kind !== kind || !isDeepStrictEqual(repeated, original)) {
      throw new AppError(409, 'ID_IN_USE', 'Unter dieser ID gibt es bereits eine andere Buchung.')
    }
    return { entry: existing, created: false }
  }

  await assertRoom(tx, limit, kind)
  const today = todayIn(household.timezone, now)
  const content = { ...draft, date: draft.date ?? today }
  await assertUnlocked(tx, participants(content))
  await assertAllowed(tx, kind, content, today)
  const { shares, ...columns } = content
  const householdId = household.id
  await tx.insert(entries).values({ ...columns, id, householdId, kind, createdBy: actorId, createdAt: now })
  await insertShares(tx, householdId, id, shares)
  return { entry: await getEntry(tx, id), created: true }
}

/** Replaces the content of an expense or payment. `version` is the one the change is based on. */
export async function updateEntry(
  tx: Tx,
  me: Membership,
  entryId: string,
  input: { version: number } & (({ kind: 'expense' } & ExpenseContent) | ({ kind: 'payment' } & PaymentContent)),
  limit: number,
  now: Date,
): Promise<StoredEntry> {
  const household = await lockForWriting(tx, me.id, now)
  const entry = await findForChange(tx, entryId, input.version)
  if (entry.kind !== input.kind) {
    throw new AppError(409, 'KIND_FIXED', 'Die Art einer Buchung ist nicht änderbar.')
  }
  if (input.description !== entry.description) assertReadable(input.description)
  const { kind, ...draft } = input.kind === 'expense' ? expenseDraft(input) : paymentDraft(input)
  const before = contentOf(entry)
  const after = { ...draft, date: input.date }
  await assertUnlocked(tx, [...participants(before), ...participants(after)])
  if (isDeepStrictEqual(before, after)) return entry
  // Every change raises the version by one.
  if (entry.version > MAX_CHANGES) {
    const message = `Diese Buchung wurde schon ${MAX_CHANGES}-mal geändert. Lösche sie und erfasse sie neu.`
    throw new AppError(409, 'TOO_MANY_CHANGES', message)
  }
  await assertRoomToSettle(tx, limit)
  await assertAllowed(tx, kind, after, todayIn(household.timezone, now))

  const { shares, ...columns } = after
  await tx.update(entries).set({ ...columns, version: entry.version + 1 }).where(isEntry(entry.id))
  await tx
    .delete(entryShares)
    .where(and(eq(entryShares.householdId, household.id), eq(entryShares.entryId, entry.id)))
  await insertShares(tx, household.id, entry.id, shares)
  await tx
    .insert(entryHistory)
    .values({ householdId: household.id, entryId: entry.id, actorId: me.id, at: now, before, after })
  return getEntry(tx, entry.id)
}

/**
 * Returns the photos of the entry, whose files must be removed after the commit. Whoever moved out may
 * only take back payments that they recorded themselves. `status` is the one of `me`.
 */
export async function deleteEntry(
  tx: Tx,
  me: Membership,
  status: MemberStatus,
  entryId: string,
  version: number,
  now: Date,
): Promise<StoredFile[]> {
  const household = await lockForWriting(tx, me.id, now)
  if (status !== 'active') await assertOwnPayment(tx, me, status, entryId)
  const entry = await findForChange(tx, entryId, version)
  if (entry.kind === 'writeOff' && me.role !== 'admin') throw adminRequired()
  const before = contentOf(entry)
  await assertUnlocked(tx, participants(before))
  await tx.update(entries).set({ deletedAt: now, version: entry.version + 1 }).where(isEntry(entry.id))
  await tx
    .insert(entryHistory)
    .values({ householdId: household.id, entryId: entry.id, actorId: me.id, at: now, before })
  return deleteReceiptsOf(tx, entry.id)
}

async function assertOwnPayment(tx: Tx, me: Membership, status: MemberStatus, entryId: string): Promise<void> {
  const { kind, createdBy } = await showEntry(tx, me, status, entryId)
  const [author] = createdBy === null ? [] : await findMembers(tx, [createdBy])
  if (kind !== 'payment' || author?.userId !== me.userId) throw movedOut()
}

async function assertAllowed(tx: Tx, kind: Draft['kind'], content: EntryContent, today: string): Promise<void> {
  if (kind === 'payment') {
    if (content.payerId === content.toId) {
      throw new AppError(400, 'SAME_MEMBER', 'Eine Zahlung braucht zwei verschiedene Personen.')
    }
    if (content.date > today) {
      throw new AppError(400, 'DATE_IN_FUTURE', 'Eine Zahlung kann nicht in der Zukunft liegen.')
    }
    return
  }
  if (kind === 'writeOff') return assertWriteOff(tx, content, today)
  if (content.date > nextYear(today)) {
    throw new AppError(400, 'DATE_TOO_FAR_AHEAD', 'Das Datum darf höchstens ein Jahr in der Zukunft liegen.')
  }
  await assertParticipants(tx, content.date, participants(content))
}

async function assertWriteOff(tx: Tx, content: EntryContent, today: string): Promise<void> {
  const { payerId, amount, direction, shares } = content
  const person = (await findMembers(tx, [payerId]))[0]!
  if (memberStatus(person, today) === 'active') {
    throw new AppError(409, 'NOT_MOVED_OUT', 'Die Person ist noch nicht ausgezogen.')
  }
  const others = await findMembers(tx, shares.map((share) => share.memberId))
  // Whoever moved back in is still the same person. The app cannot offer the right choice, because the
  // list of members does not tell which memberships of somebody else belong together.
  if (others.some((m) => m.userId === person.userId && memberStatus(m, today) === 'active')) {
    throw new AppError(400, 'SAME_PERSON', 'Der Betrag lässt sich nicht auf die Person selbst verteilen.')
  }
  if (others.some((m) => memberStatus(m, today) !== 'active')) {
    const message = 'Verteilen lässt sich der Betrag nur auf andere, die in der WG wohnen.'
    throw new AppError(400, 'NOT_ACTIVE_MEMBER', message)
  }
  const balance = (await loadBalances(tx, person.householdId)).get(person.id) ?? 0
  if (amount > (direction === 'debt' ? -balance : balance)) {
    throw new AppError(400, 'AMOUNT_TOO_HIGH', 'Der Betrag ist höher als der offene Saldo.')
  }
}

/** The same day next year. As a mere limit for comparisons, 29 February needs no special treatment. */
const nextYear = (day: string) => `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`

const isEntry = (id: string) => and(eq(entries.householdId, currentHousehold), eq(entries.id, id))

async function findForChange(tx: Tx, id: string, version: number): Promise<StoredEntry> {
  const entry = await getEntry(tx, id)
  if (entry.deletedAt) throw notFound()
  if (entry.version !== version) {
    throw new AppError(409, 'ENTRY_CHANGED', 'Die Buchung wurde inzwischen geändert.')
  }
  return entry
}

/** What the entry said before its first change. */
async function originalContent(tx: Tx, entry: StoredEntry): Promise<EntryContent> {
  const [first] = await tx
    .select({ before: entryHistory.before })
    .from(entryHistory)
    .where(and(eq(entryHistory.householdId, currentHousehold), eq(entryHistory.entryId, entry.id)))
    .orderBy(asc(entryHistory.id))
    .limit(1)
  return first?.before ?? contentOf(entry)
}

async function insertShares(tx: Tx, householdId: string, entryId: string, shares: Share[]): Promise<void> {
  if (shares.length === 0) return
  await tx.insert(entryShares).values(shares.map((share) => ({ ...share, householdId, entryId })))
}

const expenseDraft = ({ date, description, amount, payerId, split }: Undated<ExpenseContent>): Draft => ({
  kind: 'expense',
  date,
  description,
  amount,
  payerId,
  toId: null,
  direction: null,
  split: sorted(split),
  shares: resolveSplit(amount, split),
})

const paymentDraft = ({ date, description, amount, payerId, toId }: Undated<PaymentContent>): Draft => ({
  kind: 'payment',
  date,
  description,
  amount,
  payerId,
  toId,
  direction: null,
  split: null,
  shares: [],
})
