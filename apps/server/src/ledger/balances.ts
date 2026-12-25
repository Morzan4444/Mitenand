import { suggestTransfers } from '@wg-app/money'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Tx } from '../db/client.js'
import { entries } from '../db/schema.js'
import { currentHousehold } from '../households/access.js'
import { listMembers } from '../households/service.js'
import { listEntries, takesPart, type Cursor } from './views.js'

// Everything here runs inside of withHousehold.

/**
 * Balance per member in cents; members without any entry are missing. The sum is always 0. Does the
 * same as `computeBalances` in packages/money, but without loading every entry.
 */
export async function loadBalances(tx: Tx, householdId: string): Promise<Map<string, number>> {
  const { rows } = await tx.execute<{ member_id: string; balance: string }>(sql`
    with valid as (
      select id, kind, amount, payer_id, to_id, case when direction = 'credit' then -1 else 1 end as sign
      from entries where household_id = ${householdId} and deleted_at is null
    )
    select member_id, sum(amount) as balance from (
      select payer_id as member_id, sign * amount as amount from valid
      union all
      select to_id, -amount from valid where kind = 'payment'
      union all
      select s.member_id, -v.sign * s.amount
      from valid v join entry_shares s on s.household_id = ${householdId} and s.entry_id = v.id
    ) as changes group by member_id`)
  return new Map(rows.map((row) => [row.member_id, Number(row.balance)]))
}

/**
 * Where one member stands, with one page of the entries behind it. `memberIds` are all people who
 * occur in any of them. The queries only match each other within a snapshot, see withHousehold.
 */
export async function loadPosition(tx: Tx, householdId: string, memberId: string, after: Cursor | undefined) {
  const balances = await loadBalances(tx, householdId)
  const transfers = suggestTransfers(balances).filter(({ fromId, toId }) => fromId === memberId || toId === memberId)
  const mine = takesPart([memberId])
  const mentioned = await tx
    .selectDistinct({ id: sql<string | null>`mentioned.id` })
    .from(entries)
    .innerJoin(
      sql`lateral (
        select entries.payer_id as id union all select entries.to_id union all select entries.created_by
        union all select s.member_id from entry_shares s
          where s.household_id = entries.household_id and s.entry_id = entries.id) as mentioned`,
      sql`mentioned.id is not null`,
    )
    .where(and(eq(entries.householdId, currentHousehold), isNull(entries.deletedAt), mine))
  const memberIds = new Set([memberId, ...transfers.flatMap(({ fromId, toId }) => [fromId, toId]), ...mentioned.map(({ id }) => id!)])
  return { balance: balances.get(memberId) ?? 0, transfers, memberIds: [...memberIds], ...(await listEntries(tx, after, mine)) }
}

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
