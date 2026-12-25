import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { entries, entryHistory, memberships } from '../src/db/schema.js'
import { createHousehold, createTestApp, TEST_PASSWORD, whileLocked } from './helpers.js'

// Every test holds the household lock until the requests wait for it in a known order.

const TODAY = '2027-01-10'

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: new Date(`${TODAY}T12:00:00Z`) })
})
afterAll(async () => {
  await t?.close()
})

type Name = 'Anna' | 'Ben' | 'Caro'

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, householdId))
  const id = (name: Name) => members[name].membershipId
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}${path}`,
      headers: members.Anna.headers,
      ...(payload && { payload }),
    })
  const expense = (among: Name = 'Ben') => ({
    id: randomUUID(),
    date: '2027-01-05',
    description: 'Einkauf',
    amount: 100,
    payerId: id('Anna'),
    split: { mode: 'equal' as const, memberIds: [id(among)] },
  })
  return {
    householdId,
    annasHeaders: members.Anna.headers,
    id,
    call,
    expense,
    race: (...sends: (() => ReturnType<typeof call>)[]) => whileLocked(t.db, householdId, sends),
    async balances() {
      const { balances } = (await call('GET', '/balances')).json()
      return Object.fromEntries(balances.map((b: { name: string; balance: number }) => [b.name, b.balance]))
    },
  }
}
const code = (res: { statusCode: number; body: string }) => [
  res.statusCode,
  res.body ? JSON.parse(res.body).error?.code : undefined,
]

async function withEntry() {
  const wg = await setUp()
  const { id, ...content } = wg.expense()
  expect((await wg.call('POST', '/expenses', { id, ...content })).statusCode).toBe(201)
  return {
    ...wg,
    entryId: id,
    change: () => wg.call('PUT', `/entries/${id}`, { ...content, amount: 300, kind: 'expense', version: 1 }),
    remove: () => wg.call('DELETE', `/entries/${id}?version=1`),
  }
}

test('Ändern vor Löschen: die Änderung gilt, die Löschung beruht auf einem alten Stand', async () => {
  const wg = await withEntry()
  expect((await wg.race(wg.change, wg.remove)).map(code)).toEqual([[200, undefined], [409, 'ENTRY_CHANGED']])
  expect(await wg.balances()).toMatchObject({ Anna: 300, Ben: -300 })
})

test('Löschen vor Ändern: die Buchung bleibt gelöscht', async () => {
  const wg = await withEntry()
  expect((await wg.race(wg.remove, wg.change)).map(code)).toEqual([[204, undefined], [404, 'NOT_FOUND']])
  expect(await wg.balances()).toMatchObject({ Anna: 0, Ben: 0 })
})

test('zweimal Löschen: eine Löschung im Verlauf', async () => {
  const wg = await withEntry()
  expect((await wg.race(wg.remove, wg.remove)).map(code)).toEqual([[204, undefined], [404, 'NOT_FOUND']])
  expect(await t.db.$count(entryHistory, eq(entryHistory.entryId, wg.entryId))).toBe(1)
})

test('Währung ändern und erste Buchung: nur in dieser Reihenfolge möglich', async () => {
  const requests = (wg: Awaited<ReturnType<typeof setUp>>) => ({
    change: () => wg.call('PATCH', '', { currency: 'EUR' }),
    book: () => wg.call('POST', '/expenses', wg.expense()),
  })
  const first = await setUp()
  const a = requests(first)
  expect((await first.race(a.change, a.book)).map(code)).toEqual([[200, undefined], [201, undefined]])
  const second = await setUp()
  const b = requests(second)
  expect((await second.race(b.book, b.change)).map(code)).toEqual([[201, undefined], [409, 'CURRENCY_FIXED']])
})

test('dieselbe Ausgabe, mehrmals gleichzeitig gesendet, zählt einmal', async () => {
  const wg = await setUp()
  const input = wg.expense()
  const book = () => wg.call('POST', '/expenses', input)
  expect((await wg.race(book, book, book)).map(code)).toEqual([[201, undefined], [200, undefined], [200, undefined]])
  expect(await t.db.$count(entries, eq(entries.householdId, wg.householdId))).toBe(1)
  expect(await wg.balances()).toMatchObject({ Anna: 100, Ben: -100 })
})

describe('Anna trägt den Auszug von Ben ein, während sie selbst', () => {
  /** Both lock the person first and then wait for the household. */
  const setUpWithAdmins = async () => {
    const wg = await setUp()
    expect((await wg.call('PATCH', `/members/${wg.id('Caro')}`, { role: 'admin' })).statusCode).toBe(200)
    const anna = (method: 'POST' | 'DELETE', url: string, payload?: object) => () =>
      t.app.inject({ method, url: `/api/v1${url}`, headers: wg.annasHeaders, ...(payload && { payload }) })
    const setExit = () => wg.call('PUT', `/members/${wg.id('Ben')}/exit`, { leftOn: '2027-01-20' })
    return { ...wg, anna, setExit }
  }

  test('ihr Konto löscht', async () => {
    const wg = await setUpWithAdmins()
    const results = await wg.race(wg.setExit, wg.anna('DELETE', '/me', { password: TEST_PASSWORD }))
    expect(results.map(code)).toEqual([[200, undefined], [204, undefined]])
  })

  test('eine Einladung derselben WG annimmt', async () => {
    const wg = await setUpWithAdmins()
    const { code: invite } = (await wg.call('POST', '/invites')).json()
    const results = await wg.race(wg.setExit, wg.anna('POST', `/invites/${invite}/accept`))
    // The exit has ended the invitation.
    expect(results.map(code)).toEqual([[200, undefined], [410, 'INVITE_INVALID']])
  })
})

describe('Schlussabrechnung abschliessen', () => {
  async function withFormerMember() {
    const wg = await setUp()
    const Caro = wg.id('Caro')
    expect((await wg.call('PUT', `/members/${Caro}/exit`, { leftOn: '2027-01-09' })).statusCode).toBe(200)
    return {
      ...wg,
      close: () => wg.call('POST', `/members/${Caro}/close`),
      spend: () => wg.call('POST', '/expenses', wg.expense('Caro')),
      pay: () => wg.call('POST', '/payments', { id: randomUUID(), amount: 100, payerId: wg.id('Anna'), toId: Caro }),
    }
  }

  test('zuerst: Ausgabe und Zahlung mit der Person sind gesperrt', async () => {
    const wg = await withFormerMember()
    const results = await wg.race(wg.close, wg.spend, wg.pay)
    expect(results.map(code)).toEqual([[200, undefined], [409, 'ENTRY_LOCKED'], [409, 'ENTRY_LOCKED']])
    expect(await wg.balances()).toEqual({ Anna: 0, Ben: 0 })
  })

  test.each(['spend', 'pay'] as const)('danach (%s): der offene Saldo verhindert es', async (booking) => {
    const wg = await withFormerMember()
    const results = await wg.race(wg[booking], wg.close)
    expect(results.map(code)).toEqual([[201, undefined], [409, 'BALANCE_NOT_ZERO']])
  })
})
