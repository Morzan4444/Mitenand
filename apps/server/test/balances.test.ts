import { computeBalances, suggestTransfers, type Entry } from '@wg-app/money'
import { eq } from 'drizzle-orm'
import * as fc from 'fast-check'
import { randomUUID } from 'node:crypto'
import { entry as anyEntry } from '../../../packages/money/test/arbitraries.ts'
import type { Tx } from '../src/db/client.js'
import { entries, entryShares, memberships } from '../src/db/schema.js'
import { inHousehold } from '../src/households/access.js'
import { loadBalances, loadPosition } from '../src/ledger/balances.js'
import type { Cursor } from '../src/ledger/views.js'
import { createHousehold, createTestApp } from './helpers.js'

// PostgreSQL adds up the balances. packages/money defines what they are, so both must agree.

const NOW = new Date('2027-01-10T12:00:00Z')
const NAMES = ['anna', 'ben', 'caro', 'dan', 'eva', 'finn'] as const

let t: Awaited<ReturnType<typeof createTestApp>>
let householdId: string
let idOf: (name: string) => string

beforeAll(async () => {
  t = await createTestApp({ now: NOW })
  const flat = await createHousehold(t.app, [...NAMES])
  householdId = flat.householdId
  idOf = (name) => flat.members[name as (typeof NAMES)[number]].membershipId
})
afterAll(async () => {
  await t?.close()
})

interface Booked {
  entry: Entry
  day: number
  deleted: boolean
}
/** Several on the same day, some deleted. Nobody can pay themselves. */
const ledger = fc.array(
  fc.record({
    entry: anyEntry.filter((entry) => entry.kind !== 'payment' || entry.fromId !== entry.toId),
    day: fc.integer({ min: 1, max: 9 }),
    deleted: fc.boolean(),
  }),
  { maxLength: 130 },
)

const withIds = (entry: Entry): Entry => {
  const shares = (list: { memberId: string; amount: number }[]) =>
    list.map(({ memberId, amount }) => ({ memberId: idOf(memberId), amount }))
  switch (entry.kind) {
    case 'expense':
      return { ...entry, payerId: idOf(entry.payerId), shares: shares(entry.shares) }
    case 'payment':
      return { ...entry, fromId: idOf(entry.fromId), toId: idOf(entry.toId) }
    case 'writeOff':
      return { ...entry, memberId: idOf(entry.memberId), shares: shares(entry.shares) }
  }
}

const peopleIn = (entry: Entry) =>
  entry.kind === 'payment'
    ? [entry.fromId, entry.toId]
    : [entry.kind === 'expense' ? entry.payerId : entry.memberId, ...entry.shares.map((share) => share.memberId)]

/** Returns the ids in the order given. */
async function store(tx: Tx, list: Booked[]): Promise<string[]> {
  const rows = list.map(({ entry, day, deleted }) => ({
    id: randomUUID(),
    householdId,
    kind: entry.kind,
    date: `2027-01-0${day}`,
    description: 'Zufall',
    amount: entry.amount,
    payerId: entry.kind === 'expense' ? entry.payerId : entry.kind === 'payment' ? entry.fromId : entry.memberId,
    toId: entry.kind === 'payment' ? entry.toId : null,
    direction: entry.kind === 'writeOff' ? entry.direction : null,
    split: entry.kind === 'payment' ? null : { mode: 'exact' as const, shares: entry.shares },
    createdAt: NOW,
    deletedAt: deleted ? NOW : null,
  }))
  if (rows.length > 0) await tx.insert(entries).values(rows)
  const shares = list.flatMap(({ entry }, i) =>
    entry.kind === 'payment' ? [] : entry.shares.map((share) => ({ ...share, householdId, entryId: rows[i]!.id })),
  )
  if (shares.length > 0) await tx.insert(entryShares).values(shares)
  return rows.map((row) => row.id)
}

class Undo extends Error {}

/** Every ledger starts from nothing. */
async function onLedger(list: Booked[], check: (tx: Tx, ids: string[]) => Promise<void>) {
  const attempt = t.db.transaction(async (tx) => {
    await inHousehold(tx, householdId, async () => check(tx, await store(tx, list)))
    throw new Undo()
  })
  await attempt.catch((error) => {
    if (!(error instanceof Undo)) throw error
  })
}

test('Salden aus der Datenbank gleichen denen aus packages/money und ergeben zusammen 0', async () => {
  await fc.assert(
    fc.asyncProperty(ledger, async (random) => {
      const list = random.map((booked) => ({ ...booked, entry: withIds(booked.entry) }))
      const expected = computeBalances(list.filter(({ deleted }) => !deleted).map(({ entry }) => entry))
      await onLedger(list, async (tx) => {
        const balances = await loadBalances(tx, householdId)
        expect(balances).toEqual(expected)
        expect([...balances.values()].reduce((sum, balance) => sum + balance, 0)).toBe(0)
      })
    }),
    { numRuns: 60 },
  )
}, 60_000)

test('die Schlussabrechnung zeigt über alle Seiten jede Buchung der Person genau einmal', async () => {
  await fc.assert(
    fc.asyncProperty(ledger, fc.constantFrom(...NAMES), async (random, name) => {
      const list = random.map((booked) => ({ ...booked, entry: withIds(booked.entry) }))
      const valid = list.filter(({ deleted }) => !deleted)
      const balances = computeBalances(valid.map(({ entry }) => entry))
      const me = idOf(name)
      await onLedger(list, async (tx, ids) => {
        const mine = list
          .map((booked, i) => ({ ...booked, i }))
          .filter(({ deleted, entry }) => !deleted && peopleIn(entry).includes(me))
          .sort((a, b) => b.day - a.day || b.i - a.i)
          .map(({ i }) => ids[i])
        const shown: string[] = []
        let after: Cursor | undefined
        do {
          const position = await loadPosition(tx, householdId, me, after)
          expect(position.entries.length).toBeLessThanOrEqual(50)
          shown.push(...position.entries.map((entry) => entry.id))
          expect(position.balance).toBe(balances.get(me) ?? 0)
          expect(position.transfers).toEqual(
            suggestTransfers(balances).filter(({ fromId, toId }) => fromId === me || toId === me),
          )
          expect(new Set(position.memberIds)).toEqual(
            new Set([
              me,
              ...position.transfers.flatMap(({ fromId, toId }) => [fromId, toId]),
              ...valid.filter(({ entry }) => peopleIn(entry).includes(me)).flatMap(({ entry }) => peopleIn(entry)),
            ]),
          )
          after = position.next ?? undefined
        } while (after)
        expect(shown).toEqual(mine)
      })
    }),
    { numRuns: 40 },
  )
}, 60_000)

test('Summen über der Grenze einer Ganzzahl von PostgreSQL bleiben genau', async () => {
  const [anna, ben] = [idOf('anna'), idOf('ben')]
  const amount = 100_000_000
  const entry: Entry = { kind: 'expense', payerId: anna, amount, shares: [{ memberId: ben, amount }] }
  await onLedger(Array.from({ length: 60 }, () => ({ entry, day: 1, deleted: false })), async (tx) => {
    expect(await loadBalances(tx, householdId)).toEqual(new Map([[anna, 60 * amount], [ben, -60 * amount]]))
  })
})

test('die Seiten der Schlussabrechnung über die API', async () => {
  const flat = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, flat.householdId))
  const { Anna, Ben, Caro } = flat.members
  const url = `/api/v1/households/${flat.householdId}`
  const book = async (memberId: string, description: string) => {
    const split = { mode: 'equal', memberIds: [memberId] }
    const payload = { id: randomUUID(), date: '2027-01-05', description, amount: 100, payerId: Anna.membershipId, split }
    const res = await t.app.inject({ method: 'POST', url: `${url}/expenses`, headers: Anna.headers, payload })
    expect(res.statusCode).toBe(201)
  }
  await book(Ben.membershipId, 'Ben, älteste')
  for (let i = 0; i < 50; i++) await book(Ben.membershipId, `Ben ${i}`)
  await book(Caro.membershipId, 'Caro')
  const get = async (query = '') => {
    const path = `${url}/members/${Ben.membershipId}/settlement${query}`
    const res = await t.app.inject({ method: 'GET', url: path, headers: Ben.headers })
    return res.statusCode === 200 ? res.json() : res.statusCode
  }
  const first = await get()
  expect(first.entries).toHaveLength(50)
  expect(first.entries[0].description).toBe('Ben 49')
  const second = await get(`?cursor=${first.nextCursor}`)
  expect(second).toMatchObject({ balance: -5100, nextCursor: null, transfers: first.transfers, members: first.members })
  expect(second.entries.map((e: { description: string }) => e.description)).toEqual(['Ben, älteste'])
  expect(first.members.map((m: { name: string }) => m.name)).toEqual(['Anna', 'Ben'])
  expect(await get('?cursor=2027-01-05')).toBe(400)
})
