import { isDeepStrictEqual } from 'node:util'
import { computeBalances, resolveSplit, suggestTransfers, type Entry, type Share, type Split } from '@wg-app/money'
import { and, asc, desc, eq, getTableColumns, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { entries, entryHistory, entryShares, households, memberships, users, type EntryContent } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import {
  adminRequired,
  currentHousehold,
  isMemberOn,
  lockHousehold,
  memberStatus,
  movedOut,
  type Household,
  type MemberStatus,
  type Membership,
} from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { listMembers } from '../households/service.js'
import { deleteReceiptsOf, type StoredFile } from '../receipts/store.js'

// Everything here runs inside of withHousehold.

const PAGE_SIZE = 50

type EntryRow = typeof entries.$inferSelect
type StoredEntry = EntryRow & { shares: Share[]; receiptIds: string[] }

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
type Recurrence =
  | { recurringId: string; recurringDueOn: string }
  | { recurringId?: undefined; recurringDueOn?: undefined }

type Draft = Undated<EntryContent> & { kind: EntryRow['kind'] }

/**
 * Books an expense. Repeating the call with the same id and content returns the existing entry in
 * its present state. `actorId` null stands for the system, whose bookings are no sign of activity.
 */
export function createExpense(tx: Tx, input: New<ExpenseContent> & Recurrence, actorId: string | null, now: Date) {
  const { recurringId, recurringDueOn } = input
  return createEntry(tx, input.id, expenseDraft(input), actorId, now, { recurringId, recurringDueOn })
}

/** Like `createExpense`, for money that one member gave another. */
export function createPayment(tx: Tx, input: New<PaymentContent>, actorId: string | null, now: Date) {
  return createEntry(tx, input.id, paymentDraft(input), actorId, now)
}

/**
 * For payments that people report themselves: whoever moved out may only do so for payments of their
 * own. `status` is the one of `me`.
 */
export async function reportPayment(tx: Tx, me: Membership, status: MemberStatus, input: New<PaymentContent>, now: Date) {
  if (status !== 'active') {
    const involved = await findMembers(tx, [input.payerId, input.toId])
    if (!involved.some((m) => m.userId === me.userId)) throw movedOut()
  }
  return createPayment(tx, input, me.id, now)
}

/** Like `createExpense`. Who may do it is up to the caller; the state of the member is checked here. */
export function createWriteOff(tx: Tx, input: WriteOff, actorId: string, now: Date) {
  const { id, memberId, direction, amount, split } = input
  const shares = resolveSplit(amount, split)
  const draft = { date: undefined, description: '', amount, payerId: memberId, toId: null, direction, shares }
  return createEntry(tx, id, { ...draft, kind: 'writeOff', split: sorted(split) }, actorId, now)
}

async function createEntry(
  tx: Tx,
  id: string,
  { kind, ...draft }: Draft,
  actorId: string | null,
  now: Date,
  recurrence: Partial<Recurrence> = {},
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

  const today = todayIn(household.timezone, now)
  const content = { ...draft, date: draft.date ?? today }
  await assertUnlocked(tx, participants(content))
  await assertAllowed(tx, kind, content, today)
  const { shares, ...columns } = content
  const householdId = household.id
  await tx.insert(entries).values({ ...columns, ...recurrence, id, householdId, kind, createdBy: actorId, createdAt: now })
  await insertShares(tx, householdId, id, shares)
  return { entry: await getEntry(tx, id), created: true }
}

/** Replaces the content of an expense or payment. `version` is the one the change is based on. */
export async function updateEntry(
  tx: Tx,
  me: Membership,
  entryId: string,
  input: { version: number } & (({ kind: 'expense' } & ExpenseContent) | ({ kind: 'payment' } & PaymentContent)),
  now: Date,
): Promise<StoredEntry> {
  const household = await lockForWriting(tx, me.id, now)
  const entry = await findForChange(tx, entryId, input.version)
  if (entry.kind !== input.kind) {
    throw new AppError(409, 'KIND_FIXED', 'Die Art einer Buchung ist nicht änderbar.')
  }
  const { kind, ...draft } = input.kind === 'expense' ? expenseDraft(input) : paymentDraft(input)
  const before = contentOf(entry)
  const after = { ...draft, date: input.date }
  await assertUnlocked(tx, [...participants(before), ...participants(after)])
  if (isDeepStrictEqual(before, after)) return entry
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

/** Returns the photos of the entry, whose files must be removed after the commit. */
export async function deleteEntry(
  tx: Tx,
  me: Membership,
  entryId: string,
  version: number,
  now: Date,
): Promise<StoredFile[]> {
  const household = await lockForWriting(tx, me.id, now)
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

/** The position after an entry in the list, as it was when the page was read. */
export interface Cursor {
  date: string
  id: string
}

type Page<T> = { entries: T[]; next: Cursor | null }

function toPage<T extends Cursor>(rows: T[]): Page<T> {
  const page = rows.slice(0, PAGE_SIZE)
  const last = rows.length > PAGE_SIZE ? page.at(-1) : undefined
  return { entries: page, next: last ? { date: last.date, id: last.id } : null }
}

export async function listEntries(tx: Tx, after: Cursor | undefined): Promise<Page<StoredEntry>> {
  // The date comes from the cursor, because the entry may have been moved to another day since. Its
  // place in the order of creation never changes.
  const older =
    after &&
    sql`(${entries.date}, ${entries.seq}) <
      (${after.date}::date, (select c.seq from entries c where c.household_id = ${currentHousehold} and c.id = ${after.id}))`
  const rows = await selectEntries(tx, and(isNull(entries.deletedAt), older))
    .orderBy(desc(entries.date), desc(entries.seq))
    .limit(PAGE_SIZE + 1)
  return toPage(rows)
}

export type DeletedEntry = StoredEntry & { deletedBy: string | null; deletedByName: string | null }

/** Deleted entries, the latest deletion first. */
export async function listDeletedEntries(tx: Tx, after: Cursor | undefined): Promise<Page<DeletedEntry>> {
  // Nothing about a deleted entry changes any more, so that its id is enough to find the position.
  const older =
    after &&
    sql`(${entries.deletedAt}, ${entries.seq}) <
      (select c.deleted_at, c.seq from entries c where c.household_id = ${currentHousehold} and c.id = ${after.id})`
  const rows = await selectDeletedEntries(tx, older)
    .orderBy(desc(entries.deletedAt), desc(entries.seq))
    .limit(PAGE_SIZE + 1)
  return toPage(rows)
}

const selectDeletedEntries = (tx: Tx, condition: SQL | undefined) =>
  tx
    .select({
      ...getTableColumns(entries),
      shares: sharesOfEntry,
      receiptIds: receiptIdsOfEntry,
      deletedBy: entryHistory.actorId,
      deletedByName: users.name,
    })
    .from(entries)
    .innerJoin(
      entryHistory,
      and(
        eq(entryHistory.householdId, entries.householdId),
        eq(entryHistory.entryId, entries.id),
        isNull(entryHistory.after),
      ),
    )
    .leftJoin(memberships, eq(memberships.id, entryHistory.actorId))
    .leftJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(entries.householdId, currentHousehold), isNotNull(entries.deletedAt), condition))

/**
 * One entry as the lists show it. Whoever moved out only finds what is part of their own open
 * settlements. `status` is the one of `me`.
 */
export async function showEntry(
  tx: Tx,
  me: Membership,
  status: MemberStatus,
  id: string,
): Promise<StoredEntry | DeletedEntry> {
  if (status !== 'active') {
    const own = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(eq(memberships.householdId, currentHousehold), eq(memberships.userId, me.userId), isNull(memberships.closedAt)),
      )
    const entry = await getEntry(tx, id)
    if (entry.deletedAt || !own.some((membership) => participants(entry).includes(membership.id))) throw notFound()
    return entry
  }
  const [deleted] = await selectDeletedEntries(tx, eq(entries.id, id))
  return deleted ?? getEntry(tx, id)
}

/** Changes and deletion of an entry, oldest first. Also for deleted entries. */
export async function listHistory(tx: Tx, entryId: string) {
  await getEntry(tx, entryId)
  return tx
    .select({
      actorId: entryHistory.actorId,
      actorName: users.name,
      at: entryHistory.at,
      before: entryHistory.before,
      after: entryHistory.after,
    })
    .from(entryHistory)
    .leftJoin(memberships, eq(memberships.id, entryHistory.actorId))
    .leftJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(entryHistory.householdId, currentHousehold), eq(entryHistory.entryId, entryId)))
    .orderBy(asc(entryHistory.id))
}

/** Balance per member in cents; members without any entry are missing. The sum is always 0. */
export async function loadBalances(tx: Tx, householdId: string): Promise<Map<string, number>> {
  const { kind, amount, payerId, toId, direction } = entries
  const rows = await tx
    .select({ kind, amount, payerId, toId, direction, shares: sharesOfEntry })
    .from(entries)
    .where(and(eq(entries.householdId, householdId), isNull(entries.deletedAt)))
  return computeBalances(rows.map(toMoneyEntry))
}

/** Where one member stands. All from one query, so that the balance always matches the entries. */
export async function loadPosition(tx: Tx, memberId: string) {
  const all = await selectEntries(tx, isNull(entries.deletedAt)).orderBy(desc(entries.date), desc(entries.seq))
  const balances = computeBalances(all.map(toMoneyEntry))
  return {
    balance: balances.get(memberId) ?? 0,
    transfers: suggestTransfers(balances).filter(({ fromId, toId }) => fromId === memberId || toId === memberId),
    entries: all.filter((entry) => participants(entry).includes(memberId)),
  }
}

/** Expenses with this member before the first or after the last day, as the API shows entries. */
export async function listExpensesOutside(tx: Tx, memberId: string, joinedOn: string, leftOn: string | null) {
  const rows = await selectEntries(
    tx,
    and(
      isNull(entries.deletedAt),
      eq(entries.kind, 'expense'),
      or(eq(entries.payerId, memberId), isSharedBy([memberId])),
      or(lt(entries.date, joinedOn), leftOn === null ? undefined : gt(entries.date, leftOn)),
    ),
  ).orderBy(desc(entries.date), desc(entries.seq))
  return rows.map(entryView)
}

/** Valid entries in which one of these members takes part, newest first. */
export const listEntriesWith = (tx: Tx, memberIds: string[]): Promise<StoredEntry[]> => {
  const { payerId, toId, date, seq, deletedAt } = entries
  const takesPart = or(inArray(payerId, memberIds), inArray(toId, memberIds), isSharedBy(memberIds))
  return selectEntries(tx, and(isNull(deletedAt), takesPart)).orderBy(desc(date), desc(seq))
}

const isSharedBy = (memberIds: string[]) => sql`exists (
  select from entry_shares s
  where s.household_id = entries.household_id and s.entry_id = entries.id and s.member_id in ${memberIds})`

/** Everybody who lives here or still has an open balance, with the payments that would settle it all. */
export async function getBalances(tx: Tx, householdId: string, now: Date) {
  // In this order, nobody who joins in between can have a balance but be missing from the members.
  const balances = await loadBalances(tx, householdId)
  const members = await listMembers(tx, householdId, now)
  return {
    balances: members
      .map(({ id, name, status }) => ({ memberId: id, name, status, balance: balances.get(id) ?? 0 }))
      .filter(({ status, balance }) => status === 'active' || balance !== 0),
    suggestions: suggestTransfers(balances),
  }
}

/** Everybody was a member of this household on that day. */
export async function assertParticipants(tx: Tx, date: string, memberIds: string[]): Promise<void> {
  const members = await findMembers(tx, memberIds)
  if (!members.every((m) => isMemberOn(m, date))) {
    throw new AppError(400, 'NOT_MEMBER_ON_DATE', 'Nicht alle Beteiligten wohnten an diesem Datum in der WG.')
  }
}

/** Nobody's settlement is closed. Needs the lock on the household to stay true. */
export async function assertUnlocked(tx: Tx, memberIds: string[]): Promise<void> {
  const members = await findMembers(tx, memberIds)
  if (members.some((m) => m.closedAt)) {
    const message = 'Die Schlussabrechnung einer beteiligten Person ist abgeschlossen.'
    throw new AppError(409, 'ENTRY_LOCKED', message)
  }
}

async function findMembers(tx: Tx, memberIds: string[]): Promise<Membership[]> {
  const ids = [...new Set(memberIds)]
  const members = await tx
    .select()
    .from(memberships)
    .where(and(eq(memberships.householdId, currentHousehold), inArray(memberships.id, ids)))
  if (members.length !== ids.length) {
    throw new AppError(400, 'UNKNOWN_MEMBER', 'Mindestens eine Person gehört nicht zu dieser WG.')
  }
  return members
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
  // Whoever moved back in is still the same person.
  if (others.some((m) => memberStatus(m, today) !== 'active' || m.userId === person.userId)) {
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

/** Makes all writing in a household happen one after the other. */
export async function lockForWriting(tx: Tx, actorId: string | null, now: Date): Promise<Household> {
  const household = await lockHousehold(tx, currentHousehold)
  if (actorId !== null) {
    await tx.update(households).set({ lastActivityAt: now }).where(eq(households.id, household.id))
  }
  return household
}

const isEntry = (id: string) => and(eq(entries.householdId, currentHousehold), eq(entries.id, id))

// Part of the same statement as the entry, so that a change in between cannot separate the two.
// The columns of entries are written out: Drizzle would insert them without the name of the table,
// and "household_id" alone would mean the one of entry_shares.
const sharesOfEntry = sql<Share[]>`(
  select coalesce(json_agg(json_build_object('memberId', s.member_id, 'amount', s.amount) order by s.member_id), '[]')
  from entry_shares s where s.household_id = entries.household_id and s.entry_id = entries.id)`

const receiptIdsOfEntry = sql<string[]>`(
  select coalesce(json_agg(r.id order by r.created_at, r.id), '[]')
  from receipts r where r.household_id = entries.household_id and r.entry_id = entries.id)`

const selectEntries = (tx: Tx, condition: SQL | undefined) =>
  tx
    .select({ ...getTableColumns(entries), shares: sharesOfEntry, receiptIds: receiptIdsOfEntry })
    .from(entries)
    .where(and(eq(entries.householdId, currentHousehold), condition))

async function findEntry(tx: Tx, id: string): Promise<StoredEntry | undefined> {
  const [entry] = await selectEntries(tx, eq(entries.id, id))
  return entry
}

export async function getEntry(tx: Tx, id: string): Promise<StoredEntry> {
  const entry = await findEntry(tx, id)
  if (!entry) throw notFound()
  return entry
}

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

/** The entry as the API shows it. Lists every field, so that new columns stay internal at first. */
const entryView = (entry: StoredEntry) => ({
  id: entry.id,
  kind: entry.kind,
  version: entry.version,
  ...contentOf(entry),
  createdBy: entry.createdBy,
  createdAt: entry.createdAt,
  deletedAt: entry.deletedAt,
  receiptIds: entry.receiptIds,
})

const contentOf = ({ date, description, amount, payerId, toId, direction, split, shares }: StoredEntry): EntryContent => ({
  date,
  description,
  amount,
  payerId,
  toId,
  direction,
  split,
  shares,
})

export const participants = ({ payerId, toId, shares }: Pick<EntryContent, 'payerId' | 'toId' | 'shares'>) => [
  payerId,
  ...(toId === null ? [] : [toId]),
  ...shares.map((share) => share.memberId),
]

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

/** Neither the order of the participants nor a share of -0 instead of 0 may look like a difference. */
export function sorted(split: Split): Split {
  const byMember = (a: { memberId: string }, b: { memberId: string }) => (a.memberId < b.memberId ? -1 : 1)
  switch (split.mode) {
    case 'equal':
      return { mode: 'equal', memberIds: split.memberIds.toSorted() }
    case 'weights':
      return { mode: 'weights', weights: split.weights.toSorted(byMember) }
    case 'exact':
      return { mode: 'exact', shares: split.shares.toSorted(byMember).map((share) => ({ ...share, amount: share.amount + 0 })) }
  }
}

type MoneyColumns = Pick<StoredEntry, 'kind' | 'amount' | 'payerId' | 'toId' | 'direction' | 'shares'>

function toMoneyEntry({ kind, amount, payerId, toId, direction, shares }: MoneyColumns): Entry {
  if (kind === 'expense') return { kind, payerId, amount, shares }
  // The database guarantees both columns for their kind.
  if (kind === 'payment') return { kind, fromId: payerId, toId: toId!, amount }
  return { kind, memberId: payerId, direction: direction!, amount, shares }
}
