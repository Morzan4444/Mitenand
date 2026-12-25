import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import type { AppDeps } from '../app.js'
import { unauthenticated } from '../auth/sessions.js'
import type { Tx } from '../db/client.js'
import { households, memberships, receipts, recurringExpenses, shoppingItems, tasks, users, type RecurringSplit } from '../db/schema.js'
import { currentHousehold, inHousehold, memberStatus, type Household, type Membership } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { listEntriesWith } from '../ledger/views.js'

const person = z.object({ name: z.string(), me: z.boolean() })
const shares = z.array(person.extend({ amount: z.int() }))
const exportedHousehold = z.object({
  id: z.uuid(),
  name: z.string(),
  currency: z.string(),
  timezone: z.string(),
  memberships: z.array(
    z.object({
      id: z.uuid(),
      role: z.enum(['admin', 'member']),
      joinedOn: z.string(),
      leftOn: z.string().nullable(),
      status: z.enum(['active', 'movedOut', 'closed']),
    }),
  ),
  entries: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(['expense', 'payment', 'writeOff']),
      date: z.string(),
      description: z.string(),
      amount: z.int().describe('In Rappen'),
      payer: person,
      to: person.nullable(),
      direction: z.enum(['debt', 'credit']).nullable(),
      shares,
      createdBy: person.nullable(),
      createdAt: z.date(),
    }),
  ),
  recurring: z.array(
    z.object({
      id: z.uuid(),
      description: z.string(),
      amount: z.int(),
      payer: person,
      split: z.object({
        mode: z.enum(['equal', 'weights', 'exact']),
        members: z.union([
          z.literal('all'),
          z.array(person.extend({ weight: z.int().optional(), amount: z.int().optional() })),
        ]),
      }),
      rhythm: z.object({ unit: z.enum(['week', 'month', 'year']), interval: z.int() }),
      startOn: z.string(),
      endOn: z.string().nullable(),
    }),
  ),
  receipts: z.array(z.object({ id: z.uuid(), entryId: z.uuid(), bytes: z.int(), createdAt: z.date() })),
  shopping: z.array(z.object({ name: z.string(), quantity: z.string().nullable(), createdAt: z.date() })),
  tasks: z.array(
    z.object({
      title: z.string(),
      note: z.string(),
      assignee: person.nullable(),
      dueOn: z.string().nullable(),
      createdBy: person,
      createdAt: z.date(),
      doneAt: z.date().nullable(),
    }),
  ),
})
export const accountExport = z.object({
  exportedAt: z.date(),
  profile: z.object({ id: z.uuid(), email: z.string(), name: z.string(), createdAt: z.date() }),
  households: z.array(exportedHousehold),
})

/**
 * Everything about one person. Of others it contains only their display names and what they wrote in
 * entries, templates and lists that concern this person. Closed settlements are included, because these
 * entries were visible to the person until the end.
 */
export function exportAccount({ db, now }: AppDeps, userId: string): Promise<z.infer<typeof accountExport>> {
  return db.transaction(
    async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, userId))
      if (!user?.email) throw unauthenticated()
      const rows = await tx
        .select({ membership: memberships, household: households })
        .from(memberships)
        .innerJoin(households, eq(households.id, memberships.householdId))
        .where(eq(memberships.userId, userId))
        .orderBy(asc(households.name), asc(households.id), asc(memberships.joinedOn))
      const exported = []
      for (const own of Map.groupBy(rows, (row) => row.household.id).values()) {
        const { household } = own[0]!
        const mine = own.map((row) => row.membership)
        const today = todayIn(household.timezone, now())
        exported.push(await inHousehold(tx, household.id, () => exportHousehold(tx, household, mine, today)))
      }
      const { id, email, name, createdAt } = user
      return { exportedAt: now(), profile: { id, email, name, createdAt }, households: exported }
    },
    // One state for all queries.
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

async function exportHousehold(
  tx: Tx,
  { id, name, currency, timezone }: Household,
  mine: Membership[],
  today: string,
): Promise<z.infer<typeof exportedHousehold>> {
  const myIds = mine.map((m) => m.id)
  const members = await tx
    .select({ id: memberships.id, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.householdId, currentHousehold))
  const names = new Map(members.map((m) => [m.id, m.name]))
  const personOf = (memberId: string) => ({ name: names.get(memberId) ?? '', me: myIds.includes(memberId) })

  const own = await listEntriesWith(tx, myIds)
  // Others may have changed the templates and lists since, which are only for people who live there.
  const isActive = mine.some((m) => memberStatus(m, today) === 'active')
  const templates = isActive
    ? await tx
        .select()
        .from(recurringExpenses)
        .where(and(eq(recurringExpenses.householdId, currentHousehold), inArray(recurringExpenses.createdBy, myIds)))
        .orderBy(asc(recurringExpenses.description), asc(recurringExpenses.id))
    : []
  const { name: item, quantity, createdAt } = shoppingItems
  const isMine = and(eq(shoppingItems.householdId, currentHousehold), inArray(shoppingItems.addedBy, myIds))
  const shopping = isActive
    ? await tx
        .select({ name: item, quantity, createdAt })
        .from(shoppingItems)
        .where(and(isMine, isNull(shoppingItems.removedAt)))
        .orderBy(asc(createdAt), asc(shoppingItems.id))
    : []
  const concernsMe = or(inArray(tasks.createdBy, myIds), inArray(tasks.assigneeId, myIds))
  const ownTasks = isActive
    ? await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.householdId, currentHousehold), concernsMe))
        .orderBy(asc(tasks.createdAt), asc(tasks.id))
    : []
  const photos = await tx
    .select({ id: receipts.id, entryId: receipts.entryId, bytes: receipts.bytes, createdAt: receipts.createdAt })
    .from(receipts)
    .where(and(eq(receipts.householdId, currentHousehold), inArray(receipts.createdBy, myIds)))
    .orderBy(asc(receipts.createdAt), asc(receipts.id))

  return {
    id,
    name,
    currency,
    timezone,
    memberships: mine.map((m) => ({
      id: m.id,
      role: m.role,
      joinedOn: m.joinedOn,
      leftOn: m.leftOn,
      status: memberStatus(m, today),
    })),
    entries: own.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      date: entry.date,
      description: entry.description,
      amount: entry.amount,
      payer: personOf(entry.payerId),
      to: entry.toId === null ? null : personOf(entry.toId),
      direction: entry.direction,
      shares: entry.shares.map(({ memberId, amount }) => ({ ...personOf(memberId), amount })),
      createdBy: entry.createdBy === null ? null : personOf(entry.createdBy),
      createdAt: entry.createdAt,
    })),
    recurring: templates.map((template) => ({
      id: template.id,
      description: template.description,
      amount: template.amount,
      payer: personOf(template.payerId),
      split: { mode: template.split.mode, members: membersOf(template.split, personOf) },
      rhythm: template.rhythm,
      startOn: template.startOn,
      endOn: template.endOn,
    })),
    receipts: photos,
    shopping,
    tasks: ownTasks.map(({ title, note, assigneeId, dueOn, createdBy, createdAt, doneAt }) => ({
      title,
      note,
      assignee: assigneeId === null ? null : personOf(assigneeId),
      dueOn,
      createdBy: personOf(createdBy),
      createdAt,
      doneAt,
    })),
  }
}

function membersOf<P>(split: RecurringSplit, personOf: (memberId: string) => P) {
  switch (split.mode) {
    case 'equal':
      return split.memberIds === 'all' ? ('all' as const) : split.memberIds.map((id) => personOf(id))
    case 'weights':
      return split.weights.map(({ memberId, weight }) => ({ ...personOf(memberId), weight }))
    case 'exact':
      return split.shares.map(({ memberId, amount }) => ({ ...personOf(memberId), amount }))
  }
}
