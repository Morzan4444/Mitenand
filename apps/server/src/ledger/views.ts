import type { Share } from '@wg-app/money'
import { and, asc, desc, eq, getTableColumns, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { entries, entryHistory, memberships, users, type EntryContent } from '../db/schema.js'
import { notFound } from '../errors.js'
import { currentHousehold, type MemberStatus, type Membership } from '../households/access.js'
import { participants } from './rules.js'

// Everything here runs inside of withHousehold.

const PAGE_SIZE = 50
export type EntryRow = typeof entries.$inferSelect
export type StoredEntry = EntryRow & { shares: Share[]; receiptIds: string[] }

/** The position after an entry in the list, as it was when the page was read. */
export interface Cursor {
  date: string
  id: string
}

export type Page<T> = { entries: T[]; next: Cursor | null }

function toPage<T extends Cursor>(rows: T[]): Page<T> {
  const page = rows.slice(0, PAGE_SIZE)
  const last = rows.length > PAGE_SIZE ? page.at(-1) : undefined
  return { entries: page, next: last ? { date: last.date, id: last.id } : null }
}

export async function listEntries(tx: Tx, after: Cursor | undefined, condition?: SQL): Promise<Page<StoredEntry>> {
  // The date comes from the cursor, because the entry may have been moved to another day since. Its
  // place in the order of creation never changes.
  const older =
    after &&
    sql`(${entries.date}, ${entries.seq}) <
      (${after.date}::date, (select c.seq from entries c where c.household_id = ${currentHousehold} and c.id = ${after.id}))`
  const rows = await selectEntries(tx, and(isNull(entries.deletedAt), condition, older))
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

/** Expenses with this member before the first or after the last day, as the API shows entries; at most one page. */
export async function listExpensesOutside(tx: Tx, memberId: string, joinedOn: string, leftOn: string | null) {
  const rows = await selectEntries(
    tx,
    and(
      isNull(entries.deletedAt),
      eq(entries.kind, 'expense'),
      or(eq(entries.payerId, memberId), isSharedBy([memberId])),
      or(lt(entries.date, joinedOn), leftOn === null ? undefined : gt(entries.date, leftOn)),
    ),
  )
    .orderBy(desc(entries.date), desc(entries.seq))
    .limit(PAGE_SIZE + 1)
  return { entries: rows.slice(0, PAGE_SIZE).map(entryView), more: rows.length > PAGE_SIZE }
}

/** Valid entries in which one of these members takes part, newest first. */
export const listEntriesWith = (tx: Tx, memberIds: string[]): Promise<StoredEntry[]> => {
  const { date, seq, deletedAt } = entries
  return selectEntries(tx, and(isNull(deletedAt), takesPart(memberIds))).orderBy(desc(date), desc(seq))
}

export const takesPart = (memberIds: string[]) =>
  or(inArray(entries.payerId, memberIds), inArray(entries.toId, memberIds), isSharedBy(memberIds))

const isSharedBy = (memberIds: string[]) => sql`exists (
  select from entry_shares s
  where s.household_id = entries.household_id and s.entry_id = entries.id and s.member_id in ${memberIds})`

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

export async function findEntry(tx: Tx, id: string): Promise<StoredEntry | undefined> {
  const [entry] = await selectEntries(tx, eq(entries.id, id))
  return entry
}

export async function getEntry(tx: Tx, id: string): Promise<StoredEntry> {
  const entry = await findEntry(tx, id)
  if (!entry) throw notFound()
  return entry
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

export const contentOf = ({ date, description, amount, payerId, toId, direction, split, shares }: StoredEntry): EntryContent => ({
  date,
  description,
  amount,
  payerId,
  toId,
  direction,
  split,
  shares,
})
