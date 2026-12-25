import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { entries, entryHistory, memberships, sessions } from '../src/db/schema.js'
import { bookDueExpenses } from '../src/recurring/service.js'
import { createHousehold, createTestApp } from './helpers.js'

// How many entries and recurring expenses a household may have, and what still works at the limit.

const noon = (day: string) => new Date(`${day}T12:00:00Z`)
const TODAY = '2027-01-10'
const MAX_ENTRIES = 5
const MAX_TEMPLATES = 2

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({
    now: noon(TODAY),
    env: { LIMIT_ENTRIES_PER_HOUSEHOLD: MAX_ENTRIES, LIMIT_TEMPLATES_PER_HOUSEHOLD: MAX_TEMPLATES },
  })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(noon(TODAY)))

type Name = 'Anna' | 'Ben' | 'Caro'

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2025-01-01' }).where(eq(memberships.householdId, householdId))
  await t.db.update(sessions).set({ expiresAt: noon('2030-01-01') })
  const id = (name: Name) => members[name].membershipId
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object, as: Name = 'Anna') =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  const expense = (more: object = {}) => ({
    id: randomUUID(),
    date: '2027-01-05',
    description: 'Einkauf',
    amount: 300,
    payerId: id('Anna'),
    split: { mode: 'equal', memberIds: [id('Caro')] },
    ...more,
  })
  const template = (more: object = {}) => ({
    id: randomUUID(),
    description: 'Miete',
    amount: 9000,
    payerId: id('Anna'),
    split: { mode: 'equal', memberIds: 'all' },
    rhythm: { unit: 'week', interval: 1 },
    startOn: '2027-01-12',
    ...more,
  })
  return {
    householdId,
    id,
    call,
    expense,
    template,
    count: () => t.db.$count(entries, eq(entries.householdId, householdId)),
    async fill(rest = 0) {
      for (let i = rest; i < MAX_ENTRIES; i++) expect((await call('POST', '/expenses', expense())).statusCode).toBe(201)
    },
    templates: async () => (await call('GET', '/recurring')).json(),
  }
}
const code = (res: { statusCode: number; body: string }) => [
  res.statusCode,
  res.body ? JSON.parse(res.body).error?.code : undefined,
]
const FULL = [409, 'LIMIT_REACHED']

describe('Mit der höchsten Zahl von Buchungen', () => {
  test('geht keine weitere Ausgabe; wiederholen, ändern und löschen schon', async () => {
    const wg = await setUp()
    await wg.fill(1)
    const last = wg.expense()
    expect((await wg.call('POST', '/expenses', last)).statusCode).toBe(201)
    expect(code(await wg.call('POST', '/expenses', wg.expense()))).toEqual(FULL)
    // An answer that got lost.
    expect((await wg.call('POST', '/expenses', last)).statusCode).toBe(200)
    const { id, ...content } = last
    const change = { ...content, amount: 500, kind: 'expense', version: 1 }
    expect((await wg.call('PUT', `/entries/${id}`, change)).statusCode).toBe(200)
    expect((await wg.call('DELETE', `/entries/${id}?version=2`)).statusCode).toBe(204)
    expect((await wg.call('POST', '/expenses', wg.expense())).statusCode).toBe(201)
    // Another household is not affected.
    await (await setUp()).fill()
  })

  test('lassen sich Schulden weiterhin begleichen und abschreiben, und die Abrechnung geht zu', async () => {
    const wg = await setUp()
    await wg.fill()
    const pay = { id: randomUUID(), payerId: wg.id('Caro'), toId: wg.id('Anna'), amount: 1000 }
    expect((await wg.call('POST', '/payments', pay, 'Caro')).statusCode).toBe(201)
    const caro = `/members/${wg.id('Caro')}`
    expect((await wg.call('PUT', `${caro}/exit`, { leftOn: '2027-01-09' })).statusCode).toBe(200)
    const debt = { id: randomUUID(), amount: 500, split: { mode: 'equal', memberIds: [wg.id('Ben')] } }
    expect((await wg.call('POST', `${caro}/write-off`, debt)).statusCode).toBe(201)
    expect((await wg.call('POST', `${caro}/close`)).statusCode).toBe(200)
    expect(await wg.count()).toBe(MAX_ENTRIES + 2)
  })

  test('pausiert eine wiederkehrende Ausgabe mit Grund und läuft erst weiter, wenn wieder Platz ist', async () => {
    const wg = await setUp()
    const { id } = (await wg.call('POST', '/recurring', wg.template())).json()
    await wg.fill(1)
    t.setNow(noon('2027-01-26'))
    // Due on the 12th, 19th and 26th, but there is only room for one.
    expect(await bookDueExpenses(t)).toBe(1)
    const paused = { id, pausedReason: 'ENTRY_LIMIT', nextDueOn: '2027-01-19' }
    expect(await wg.templates()).toMatchObject([paused])
    expect(await bookDueExpenses(t)).toBe(0)
    expect(await wg.count()).toBe(MAX_ENTRIES)

    expect(code(await wg.call('POST', `/recurring/${id}/resume`))).toEqual([409, 'ENTRY_LIMIT'])
    expect(await wg.templates()).toMatchObject([paused])
    const own = (await wg.call('GET', '/entries')).json().entries.filter((e: { createdBy: string | null }) => e.createdBy)
    for (const entry of own.slice(0, 2)) await wg.call('DELETE', `/entries/${entry.id}?version=1`)
    expect((await wg.call('POST', `/recurring/${id}/resume`)).json()).toMatchObject({
      pausedReason: null,
      nextDueOn: '2027-02-02',
    })
  })

  test('geht niemand ohne den eigenen Anteil: beim Abschliessen wird er noch gebucht', async () => {
    const wg = await setUp()
    // Due on Caro's last day and once more after it.
    await wg.call('POST', '/recurring', wg.template())
    await wg.fill()
    t.setNow(noon('2027-01-20'))
    expect(await bookDueExpenses(t)).toBe(0)
    const caro = `/members/${wg.id('Caro')}`
    await wg.call('PUT', `${caro}/exit`, { leftOn: '2027-01-12' })
    const settlement = async () => (await wg.call('GET', `${caro}/settlement`)).json()
    expect(await settlement()).toMatchObject({ balance: -1500 })
    // Refused, but now everybody sees what is open.
    expect(code(await wg.call('POST', `${caro}/close`))).toEqual([409, 'BALANCE_NOT_ZERO'])
    expect(await settlement()).toMatchObject({ balance: -4500 })
    expect((await settlement()).entries[0]).toMatchObject({ date: '2027-01-12', amount: 9000 })
    // The date after the exit still waits for room.
    expect(await wg.templates()).toMatchObject([{ pausedReason: 'ENTRY_LIMIT', nextDueOn: '2027-01-19' }])
    const pay = { id: randomUUID(), payerId: wg.id('Caro'), toId: wg.id('Anna'), amount: 4500 }
    expect((await wg.call('POST', '/payments', pay)).statusCode).toBe(201)
    expect((await wg.call('POST', `${caro}/close`)).statusCode).toBe(200)
    expect(await wg.count()).toBe(MAX_ENTRIES + 2)
  })

  test('lässt sich auch der Termin von heute auslassen', async () => {
    const wg = await setUp()
    const { id } = (await wg.call('POST', '/recurring', wg.template())).json()
    await wg.fill()
    t.setNow(noon('2027-01-12'))
    expect(await bookDueExpenses(t)).toBe(0)
    const resumed = await wg.call('POST', `/recurring/${id}/resume`, { skipMissed: true })
    expect([resumed.statusCode, resumed.json()]).toMatchObject([200, { pausedReason: null, nextDueOn: '2027-01-19' }])
  })

  test('geht eine neue Vorlage nur, wenn sie nicht sofort bucht', async () => {
    const wg = await setUp()
    await wg.fill()
    expect(code(await wg.call('POST', '/recurring', wg.template({ startOn: TODAY })))).toEqual([409, 'ENTRY_LIMIT'])
    expect(await wg.templates()).toEqual([])
    expect((await wg.call('POST', '/recurring', wg.template())).statusCode).toBe(201)
  })
})

describe('Gelöschte Buchungen brauchen auch Platz', () => {
  const TOO_MANY = [409, 'TOO_MANY_ENTRIES']

  /** Books and deletes until so many are stored. */
  async function churn(count: number) {
    const wg = await setUp()
    for (let i = 0; i < count; i++) {
      const { id } = (await wg.call('POST', '/expenses', wg.expense())).json()
      expect((await wg.call('DELETE', `/entries/${id}?version=1`)).statusCode).toBe(204)
    }
    return wg
  }

  test('ab dem Doppelten keine Ausgabe mehr, ab dem Dreifachen auch keine Zahlung', async () => {
    const wg = await churn(2 * MAX_ENTRIES - 1)
    const last = wg.expense()
    expect((await wg.call('POST', '/expenses', last)).statusCode).toBe(201)
    expect(code(await wg.call('POST', '/expenses', wg.expense()))).toEqual(FULL)

    const payment = () => ({ id: randomUUID(), payerId: wg.id('Caro'), toId: wg.id('Anna'), amount: 10 })
    for (let i = 1; i < MAX_ENTRIES; i++) expect((await wg.call('POST', '/payments', payment())).statusCode).toBe(201)
    const caro = `/members/${wg.id('Caro')}`
    await wg.call('PUT', `${caro}/exit`, { leftOn: '2027-01-09' })
    const debt = () => ({ id: randomUUID(), amount: 10, split: { mode: 'equal', memberIds: [wg.id('Ben')] } })
    const writeOff = debt()
    expect((await wg.call('POST', `${caro}/write-off`, writeOff)).statusCode).toBe(201)

    expect(code(await wg.call('POST', `${caro}/write-off`, debt()))).toEqual(TOO_MANY)
    expect(code(await wg.call('POST', '/payments', payment()))).toEqual(TOO_MANY)
    expect(code(await wg.call('POST', '/expenses', wg.expense()))).toEqual(TOO_MANY)
    // What is stored already can still be repeated and deleted.
    expect((await wg.call('POST', `${caro}/write-off`, writeOff)).statusCode).toBe(200)
    expect((await wg.call('DELETE', `/entries/${last.id}?version=1`)).statusCode).toBe(204)
    expect(await wg.count()).toBe(3 * MAX_ENTRIES)
  })

  test('Änderungen zählen mit: zuerst endet das Buchen, dann das Ändern, nie das Löschen', async () => {
    const wg = await setUp()
    const { id, ...content } = wg.expense()
    expect((await wg.call('POST', '/expenses', { id, ...content })).statusCode).toBe(201)
    const edit = (version: number, amount = 300 + version) =>
      wg.call('PUT', `/entries/${id}`, { ...content, kind: 'expense', version, amount })
    const editUntil = async (from: number, to: number) => {
      for (let version = from; version < to; version++) expect((await edit(version)).statusCode).toBe(200)
    }
    await editUntil(1, 2 * MAX_ENTRIES)
    expect(code(await wg.call('POST', '/expenses', wg.expense()))).toEqual(FULL)

    const last = 3 * MAX_ENTRIES
    await editUntil(2 * MAX_ENTRIES, last)
    expect(code(await edit(last))).toEqual(TOO_MANY)
    const payment = { id: randomUUID(), payerId: wg.id('Caro'), toId: wg.id('Anna'), amount: 10 }
    expect(code(await wg.call('POST', '/payments', payment))).toEqual(TOO_MANY)
    // Saving without a change stores nothing.
    expect((await edit(last, 300 + last - 1)).statusCode).toBe(200)
    expect((await wg.call('DELETE', `/entries/${id}?version=${last}`)).statusCode).toBe(204)
    // The line about a deletion does not count: there can only be one for each entry.
    expect(await t.db.$count(entryHistory, eq(entryHistory.entryId, id))).toBe(last)
    expect(code(await wg.call('POST', '/payments', payment))).toEqual(TOO_MANY)
  })

  test('auch automatische Buchungen pausieren dann', async () => {
    const wg = await churn(2 * MAX_ENTRIES)
    await wg.call('POST', '/recurring', wg.template())
    t.setNow(noon('2027-01-12'))
    expect(await bookDueExpenses(t)).toBe(0)
    expect(await wg.templates()).toMatchObject([{ pausedReason: 'ENTRY_LIMIT' }])
  })
})

test('höchstens so viele wiederkehrende Ausgaben, wie der Server erlaubt', async () => {
  const wg = await setUp()
  const [first, second] = [wg.template(), wg.template()]
  for (const template of [first, second]) expect((await wg.call('POST', '/recurring', template)).statusCode).toBe(201)
  expect(code(await wg.call('POST', '/recurring', wg.template()))).toEqual(FULL)
  expect((await wg.call('POST', '/recurring', second)).statusCode).toBe(200)
  expect((await wg.call('DELETE', `/recurring/${first.id}`)).statusCode).toBe(204)
  expect((await wg.call('POST', '/recurring', wg.template())).statusCode).toBe(201)
})

describe('Ohne Grenze', () => {
  let open: typeof t
  beforeAll(async () => {
    const env = { LIMIT_ENTRIES_PER_HOUSEHOLD: 0, LIMIT_TEMPLATES_PER_HOUSEHOLD: 0 }
    open = await createTestApp({ now: noon(TODAY), env })
  })
  afterAll(async () => {
    await open?.close()
  })

  /** Starts a year ago, so that 53 dates are due. */
  async function yearlyTemplate() {
    const { householdId, members } = await createHousehold(open.app, ['Anna', 'Ben', 'Caro'])
    await open.db.update(memberships).set({ joinedOn: '2025-01-01' }).where(eq(memberships.householdId, householdId))
    const res = await open.app.inject({
      method: 'POST',
      url: `/api/v1/households/${householdId}/recurring`,
      headers: members.Anna.headers,
      payload: {
        id: randomUUID(),
        description: 'Putzmittel',
        amount: 1000,
        payerId: members.Anna.membershipId,
        split: { mode: 'equal', memberIds: 'all' },
        rhythm: { unit: 'week', interval: 1 },
        startOn: TODAY.replace('2027', '2026'),
      },
    })
    expect(res.statusCode).toBe(201)
    return { householdId, members, template: res.json() }
  }

  test('bucht eine neue Vorlage ein ganzes Jahr nach, mit wenigen Abfragen', async () => {
    const statements: string[] = []
    const client = await open.db.$client.connect()
    const prototype = Object.getPrototypeOf(client)
    client.release()
    const original = prototype.query
    prototype.query = function (config: string | { text: string }, ...rest: unknown[]) {
      statements.push(typeof config === 'string' ? config : config.text)
      return original.call(this, config, ...rest)
    }
    try {
      const { householdId, members, template } = await yearlyTemplate()
      const rows = await open.db.select().from(entries).where(eq(entries.householdId, householdId)).orderBy(entries.seq)
      expect(rows).toHaveLength(53)
      expect(rows.map((row) => row.date)).toEqual(rows.map((row) => row.date).sort())
      expect(rows.every((row) => row.recurringId === template.id && row.recurringDueOn === row.date)).toBe(true)
      const balances = await open.app.inject({
        method: 'GET',
        url: `/api/v1/households/${householdId}/balances`,
        headers: members.Anna.headers,
      })
      const sum = balances.json().balances.reduce((total: number, b: { balance: number }) => total + b.balance, 0)
      expect(sum).toBe(0)
      expect(balances.json().balances[0].balance).not.toBe(0)
    } finally {
      prototype.query = original
    }
    expect(statements.filter((text) => /insert into "?(entries|entry_shares)/.test(text)).length).toBeLessThanOrEqual(2)
  })

  test('nennt höchstens 50 Ausgaben, die einem Auszug im Weg stehen', async () => {
    const { householdId, members } = await yearlyTemplate()
    const url = `/api/v1/households/${householdId}/members/${members.Ben.membershipId}/exit`
    const leave = async (leftOn: string) =>
      (await open.app.inject({ method: 'PUT', url, headers: members.Ben.headers, payload: { leftOn } })).json().error
    const all = await leave('2025-12-31')
    expect([all.code, all.entries.length, all.more]).toEqual(['EXPENSES_AFTER_EXIT', 50, true])
    const some = await leave('2026-12-31')
    expect([some.entries.length, some.more]).toEqual([2, false])
  })
})
