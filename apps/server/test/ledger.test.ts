import { randomUUID } from 'node:crypto'
import type { Split } from '@wg-app/money'
import { and, eq, sql } from 'drizzle-orm'
import { entries, entryHistory, entryShares, households, memberships, recurringExpenses } from '../src/db/schema.js'
import { withHousehold, withHouseholdAsSystem } from '../src/households/access.js'
import { loadBalances } from '../src/ledger/balances.js'
import { bookRecurring } from '../src/ledger/entries.js'
import { createHousehold, createTestApp, createUser } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const TODAY = '2027-01-10'

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(START))

type Name = 'Anna' | 'Ben' | 'Caro'
type Payload = Record<string, unknown>

/** A household of three with shorthands for its routes; everybody has lived there since 1 January. */
async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, householdId))
  const id = { Anna: members.Anna.membershipId, Ben: members.Ben.membershipId, Caro: members.Caro.membershipId }
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: Payload, as: Name = 'Anna') =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  const all: Split = { mode: 'equal', memberIds: [id.Anna, id.Ben, id.Caro] }
  const expense = (changes: Payload = {}) => ({
    id: randomUUID(),
    date: TODAY,
    description: 'Einkauf',
    amount: 9000,
    payerId: id.Anna,
    split: all,
    ...changes,
  })
  const payment = (changes: Payload = {}) => ({
    id: randomUUID(),
    date: TODAY,
    amount: 3000,
    payerId: id.Ben,
    toId: id.Anna,
    ...changes,
  })
  const created = async (path: string, payload: Payload) => {
    const res = await call('POST', path, payload)
    expect([res.statusCode, res.body]).toEqual([201, expect.any(String)])
    return res.json()
  }
  return {
    householdId,
    members,
    id,
    all,
    call,
    expense,
    payment,
    addExpense: (changes?: Payload) => created('/expenses', expense(changes)),
    addPayment: (changes?: Payload) => created('/payments', payment(changes)),
    async balances() {
      const res = await call('GET', '/balances')
      expect(res.statusCode).toBe(200)
      return Object.fromEntries(res.json().balances.map((b: { name: string; balance: number }) => [b.name, b.balance]))
    },
    async history(entryId: string) {
      const res = await call('GET', `/entries/${entryId}/history`)
      expect(res.statusCode).toBe(200)
      return res.json()
    },
    leave: (name: Name, leftOn: string, closedAt: Date | null = null) =>
      t.db.update(memberships).set({ leftOn, closedAt }).where(eq(memberships.id, id[name])),
    async addTemplate() {
      const content = { description: 'Miete', amount: 100, payerId: id.Anna, split: all, startOn: TODAY }
      const [template] = await t.db
        .insert(recurringExpenses)
        .values({ ...content, id: randomUUID(), householdId, rhythm: { unit: 'month', interval: 1 }, createdBy: id.Anna })
        .returning()
      return template!.id
    },
    /** As Task 6 will do it: Caro's debt is spread over Anna and Ben. */
    async addWriteOff() {
      const entryId = randomUUID()
      const row = { householdId, date: TODAY, description: '', amount: 3000, payerId: id.Caro, createdAt: START }
      const shares = [id.Anna, id.Ben].map((memberId) => ({ memberId, amount: 1500 }))
      await t.db.transaction(async (tx) => {
        const split: Split = { mode: 'exact', shares }
        await tx.insert(entries).values({ ...row, id: entryId, kind: 'writeOff', direction: 'debt', split })
        await tx.insert(entryShares).values(shares.map((share) => ({ ...share, householdId, entryId })))
      })
      return entryId
    },
  }
}

type Response = Awaited<ReturnType<Awaited<ReturnType<typeof setUp>>['call']>>
const code = (res: Response) => [res.statusCode, res.json().error?.code]

describe('Ausgaben und Zahlungen', () => {
  test('Anna zahlt 90.00 für alle, danach zahlt Ben ihr 30.00', async () => {
    const wg = await setUp()
    const entry = await wg.addExpense()
    expect(entry).toEqual({
      id: expect.any(String),
      kind: 'expense',
      version: 1,
      date: TODAY,
      description: 'Einkauf',
      amount: 9000,
      payerId: wg.id.Anna,
      toId: null,
      direction: null,
      split: { mode: 'equal', memberIds: Object.values(wg.id).sort() },
      shares: Object.values(wg.id).sort().map((memberId) => ({ memberId, amount: 3000 })),
      createdBy: wg.id.Anna,
      createdAt: START.toISOString(),
      deletedAt: null,
      receiptIds: [],
    })
    expect(await wg.balances()).toEqual({ Anna: 6000, Ben: -3000, Caro: -3000 })

    const payment = await wg.addPayment()
    expect(payment).toMatchObject({ kind: 'payment', payerId: wg.id.Ben, toId: wg.id.Anna, split: null, shares: [] })
    expect(payment.description).toBe('')
    expect(await wg.balances()).toEqual({ Anna: 3000, Ben: 0, Caro: -3000 })
  })

  test('Aufteilung nach Gewichten und nach festen Beträgen', async () => {
    const wg = await setUp()
    const weights = [
      { memberId: wg.id.Anna, weight: 1 },
      { memberId: wg.id.Ben, weight: 2 },
    ]
    await wg.addExpense({ amount: 1000, payerId: wg.id.Caro, split: { mode: 'weights', weights } })
    expect(await wg.balances()).toEqual({ Anna: -333, Ben: -667, Caro: 1000 })
    const shares = [
      { memberId: wg.id.Anna, amount: 0 },
      { memberId: wg.id.Ben, amount: 500 },
    ]
    await wg.addExpense({ amount: 500, payerId: wg.id.Caro, split: { mode: 'exact', shares } })
    expect(await wg.balances()).toEqual({ Anna: -333, Ben: -1167, Caro: 1500 })
  })

  test('der Höchstbetrag kommt als ganze Zahl zurück', async () => {
    const wg = await setUp()
    const split = { mode: 'equal', memberIds: [wg.id.Ben] }
    for (let i = 0; i < 30; i++) await wg.addExpense({ amount: 100_000_000, split })
    expect(await wg.balances()).toEqual({ Anna: 3_000_000_000, Ben: -3_000_000_000, Caro: 0 })
  })

  test('ohne Datum gilt heute in der Zeitzone der WG', async () => {
    const wg = await setUp()
    t.setNow(new Date('2027-01-31T23:30:00Z'))
    expect((await wg.addExpense({ date: undefined })).date).toBe('2027-02-01')
    expect((await wg.addPayment({ date: undefined })).date).toBe('2027-02-01')
  })

  test('jede Schreiboperation gilt als Aktivität, Buchungen des Systems nicht', async () => {
    const wg = await setUp()
    const activity = async () =>
      (await t.db.select().from(households).where(eq(households.id, wg.householdId)))[0]?.lastActivityAt
    const at = (hour: number) => new Date(`2027-01-10T${hour}:00:00Z`)
    t.setNow(at(13))
    const { id } = await wg.addExpense()
    expect(await activity()).toEqual(at(13))
    t.setNow(at(14))
    await wg.addPayment()
    expect(await activity()).toEqual(at(14))
    t.setNow(at(15))
    await wg.call('DELETE', `/entries/${id}?version=1`)
    expect(await activity()).toEqual(at(15))

    t.setNow(at(16))
    const template = { id: await wg.addTemplate(), householdId: wg.householdId, description: 'Miete', amount: 100, payerId: wg.id.Anna }
    const due = [{ date: TODAY, split: wg.all }]
    await withHouseholdAsSystem(t, wg.householdId, (tx) => bookRecurring(tx, template, due, t.now()))
    expect(await activity()).toEqual(at(15))
    const [row] = await t.db.select().from(entries).where(eq(entries.recurringId, template.id))
    expect(row).toMatchObject({ createdBy: null, recurringDueOn: TODAY, date: TODAY })
  })

  test.each<[string, (id: Record<Name, string>) => Payload, string]>([
    ['Betrag 0', () => ({ amount: 0 }), 'VALIDATION_ERROR'],
    ['Bruchteil eines Rappens', () => ({ amount: 10.5 }), 'VALIDATION_ERROR'],
    ['Betrag als Text', () => ({ amount: '100' }), 'VALIDATION_ERROR'],
    ['Betrag über dem Maximum', () => ({ amount: 100_000_001 }), 'VALIDATION_ERROR'],
    ['leere Beschreibung', () => ({ description: ' ' }), 'VALIDATION_ERROR'],
    ['Nullzeichen', () => ({ description: 'a\u0000b' }), 'VALIDATION_ERROR'],
    ['halbes Zeichen', () => ({ description: 'a\ud83d' }), 'VALIDATION_ERROR'],
    ['ungültiges Datum', () => ({ date: '2027-02-30' }), 'VALIDATION_ERROR'],
    ['Datum weit in der Zukunft', () => ({ date: '2028-01-11' }), 'DATE_TOO_FAR_AHEAD'],
    ['niemand beteiligt', () => ({ split: { mode: 'equal', memberIds: [] } }), 'NO_PARTICIPANTS'],
    [
      'Person doppelt, einmal gross geschrieben',
      (id) => ({ split: { mode: 'equal', memberIds: [id.Ben, id.Ben.toUpperCase()] } }),
      'DUPLICATE_MEMBER',
    ],
    [
      'Anteile ergeben nicht den Betrag',
      (id) => ({ split: { mode: 'exact', shares: [{ memberId: id.Ben, amount: 8999 }] } }),
      'SHARE_SUM_MISMATCH',
    ],
    ['unbekannte zahlende Person', () => ({ payerId: randomUUID() }), 'UNKNOWN_MEMBER'],
  ])('ungültige Ausgabe, %s: 400', async (_, changes, expected) => {
    const wg = await setUp()
    expect(code(await wg.call('POST', '/expenses', wg.expense(changes(wg.id))))).toEqual([400, expected])
    expect(await t.db.$count(entries, eq(entries.householdId, wg.householdId))).toBe(0)
  })

  test('Emojis sind erlaubt, und ein Jahr im Voraus ebenso', async () => {
    const wg = await setUp()
    expect((await wg.addExpense({ description: ' Pizza 🍕 ', date: '2028-01-10' })).description).toBe('Pizza 🍕')
  })

  test('Zahlung an sich selbst oder in der Zukunft: 400', async () => {
    const wg = await setUp()
    const send = async (changes: Payload) => code(await wg.call('POST', '/payments', wg.payment(changes)))
    expect(await send({ toId: wg.id.Ben })).toEqual([400, 'SAME_MEMBER'])
    expect(await send({ toId: wg.id.Ben.toUpperCase() })).toEqual([400, 'SAME_MEMBER'])
    expect(await send({ date: '2027-01-11' })).toEqual([400, 'DATE_IN_FUTURE'])
    expect(await send({ amount: 0 })).toEqual([400, 'VALIDATION_ERROR'])
  })

  test('Mitglieder einer anderen WG: 400, ohne mehr zu verraten als bei einer unbekannten ID', async () => {
    const wg = await setUp()
    const foreign = (await setUp()).id.Ben
    for (const memberId of [foreign, randomUUID()]) {
      const split = { mode: 'equal', memberIds: [wg.id.Anna, memberId] }
      for (const [path, body] of [
        ['/expenses', wg.expense({ split })],
        ['/expenses', wg.expense({ payerId: memberId })],
        ['/payments', wg.payment({ toId: memberId })],
        ['/payments', wg.payment({ payerId: memberId })],
      ] as const) {
        expect(code(await wg.call('POST', path, body))).toEqual([400, 'UNKNOWN_MEMBER'])
      }
    }
  })
})

describe('Mitgliedschaft am Datum', () => {
  test('wer am Datum nicht Mitglied war, kann weder zahlen noch beteiligt sein', async () => {
    const wg = await setUp()
    await wg.leave('Caro', '2027-01-20')
    t.setNow(new Date('2027-02-05T12:00:00Z'))
    const without = { mode: 'equal', memberIds: [wg.id.Anna, wg.id.Ben] }
    const send = async (changes: Payload) => code(await wg.call('POST', '/expenses', wg.expense(changes)))
    expect(await send({ date: '2027-01-21' })).toEqual([400, 'NOT_MEMBER_ON_DATE'])
    expect(await send({ date: '2027-01-21', payerId: wg.id.Caro, split: without })).toEqual([400, 'NOT_MEMBER_ON_DATE'])
    expect(await send({ date: '2026-12-31' })).toEqual([400, 'NOT_MEMBER_ON_DATE'])
    await wg.addExpense({ date: '2027-01-20' })
    await wg.addExpense({ date: '2027-01-21', split: without })
  })

  test('für Zahlungen gilt das nicht', async () => {
    const wg = await setUp()
    await wg.addExpense()
    await wg.leave('Caro', '2027-01-20')
    t.setNow(new Date('2027-02-05T12:00:00Z'))
    await wg.addPayment({ payerId: wg.id.Caro, date: '2027-02-05' })
    expect(await wg.balances()).toEqual({ Anna: 3000, Ben: -3000 })
  })

  test('ein viertes Mitglied verändert bestehende Anteile und Salden nicht', async () => {
    const wg = await setUp()
    await wg.addExpense()
    const before = (await wg.call('GET', '/entries')).json()
    const { code: invite } = (await wg.call('POST', '/invites')).json()
    const { headers } = await createUser(t.app, 'Dan')
    const joined = await t.app.inject({ method: 'POST', url: `/api/v1/invites/${invite}/accept`, headers })
    expect(joined.statusCode).toBe(200)
    expect((await wg.call('GET', '/entries')).json()).toEqual(before)
    expect(await wg.balances()).toEqual({ Anna: 6000, Ben: -3000, Caro: -3000, Dan: 0 })
  })

  test('mit einer abgeschlossenen Person ist nichts mehr möglich', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    const { id: untouched } = await wg.addExpense({ split: { mode: 'equal', memberIds: [wg.id.Anna, wg.id.Ben] } })
    const { id: payment } = await wg.addPayment({ payerId: wg.id.Caro })
    await wg.leave('Caro', TODAY, START)
    const LOCKED = [409, 'ENTRY_LOCKED']
    expect(code(await wg.call('POST', '/expenses', wg.expense()))).toEqual(LOCKED)
    expect(code(await wg.call('POST', '/payments', wg.payment({ toId: wg.id.Caro })))).toEqual(LOCKED)
    expect(code(await wg.call('DELETE', `/entries/${id}?version=1`))).toEqual(LOCKED)
    expect(code(await wg.call('DELETE', `/entries/${payment}?version=1`))).toEqual(LOCKED)
    const put = async (entryId: string, split: Split) => {
      const { id: _, ...content } = wg.expense({ split })
      return code(await wg.call('PUT', `/entries/${entryId}`, { ...content, kind: 'expense', version: 1 }))
    }
    // Neither out of an old entry of hers nor into a new one.
    expect(await put(id, { mode: 'equal', memberIds: [wg.id.Anna, wg.id.Ben] })).toEqual(LOCKED)
    expect(await put(untouched, wg.all)).toEqual(LOCKED)
    expect(await wg.balances()).toEqual({ Anna: 7500, Ben: -7500 })
  })
})

describe('Wiederholte Anfragen', () => {
  test('dieselbe Buchung zweimal, auch gleichzeitig, zählt einmal', async () => {
    const wg = await setUp()
    for (const [path, body] of [
      ['/expenses', wg.expense()],
      ['/payments', wg.payment()],
    ] as const) {
      const responses = await Promise.all(Array.from({ length: 5 }, () => wg.call('POST', path, body)))
      expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201])
      for (const res of responses) expect(res.json()).toEqual(responses[0]!.json())
      expect((await wg.call('POST', path, body)).statusCode).toBe(200)
    }
    expect(await wg.balances()).toEqual({ Anna: 3000, Ben: 0, Caro: -3000 })
    expect((await wg.call('GET', '/entries')).json().entries).toHaveLength(2)
  })

  test('gleiche ID mit anderem Inhalt: 409', async () => {
    const wg = await setUp()
    const body = wg.expense()
    await wg.call('POST', '/expenses', body)
    const split = { mode: 'equal', memberIds: [wg.id.Anna] }
    for (const change of [{ amount: 9001 }, { description: 'Anders' }, { date: '2027-01-09' }, { payerId: wg.id.Ben }, { split }]) {
      expect(code(await wg.call('POST', '/expenses', { ...body, ...change }))).toEqual([409, 'ID_IN_USE'])
    }
    expect(code(await wg.call('POST', '/payments', wg.payment({ id: body.id })))).toEqual([409, 'ID_IN_USE'])
    expect(await wg.balances()).toEqual({ Anna: 6000, Ben: -3000, Caro: -3000 })
  })

  test('die Reihenfolge der Beteiligten und die Schreibweise der IDs sind kein anderer Inhalt', async () => {
    const wg = await setUp()
    const body = wg.expense()
    await wg.call('POST', '/expenses', body)
    const memberIds = Object.values(wg.id).reverse().map((id) => id.toUpperCase())
    const again = { ...body, id: body.id.toUpperCase(), split: { mode: 'equal', memberIds } }
    expect((await wg.call('POST', '/expenses', again)).statusCode).toBe(200)
  })

  test('ein Anteil von -0 ist dasselbe wie 0, auch bei der Wiederholung', async () => {
    const wg = await setUp()
    const shares = [{ memberId: wg.id.Ben, amount: 100 }, { memberId: wg.id.Caro, amount: 0 }]
    const body = JSON.stringify(wg.expense({ amount: 100, split: { mode: 'exact', shares } }))
    const send = () =>
      t.app.inject({
        method: 'POST',
        url: `/api/v1/households/${wg.householdId}/expenses`,
        headers: { ...wg.members.Anna.headers, 'content-type': 'application/json' },
        payload: body.replace('"amount":0', '"amount":-0'),
      })
    expect((await send()).statusCode).toBe(201)
    expect((await send()).statusCode).toBe(200)
  })

  test('ohne Datum auch nach Mitternacht noch dieselbe Buchung', async () => {
    const wg = await setUp()
    const body = wg.expense({ date: undefined })
    await wg.call('POST', '/expenses', body)
    t.setNow(new Date('2027-01-11T12:00:00Z'))
    const again = await wg.call('POST', '/expenses', body)
    expect([again.statusCode, again.json().date]).toEqual([200, TODAY])
  })

  test('nach einer Änderung bleibt die Änderung bestehen', async () => {
    const wg = await setUp()
    const body = wg.expense()
    await wg.call('POST', '/expenses', body)
    const { id, ...content } = body
    const edited = { ...content, kind: 'expense', amount: 3000 }
    await wg.call('PUT', `/entries/${id}`, { ...edited, version: 1 })
    await wg.call('PUT', `/entries/${id}`, { ...edited, description: 'Znacht', version: 2 })
    const again = await wg.call('POST', '/expenses', body)
    expect([again.statusCode, again.json()]).toEqual([
      200,
      expect.objectContaining({ amount: 3000, description: 'Znacht', version: 3 }),
    ])
    // What counts is how the entry was created, not what it looks like by now.
    expect(code(await wg.call('POST', '/expenses', { ...body, amount: 3000, description: 'Znacht' }))).toEqual([
      409,
      'ID_IN_USE',
    ])
    expect(await wg.balances()).toEqual({ Anna: 2000, Ben: -1000, Caro: -1000 })
  })

  test('nach dem Löschen oder Abschliessen entsteht nichts neu', async () => {
    const wg = await setUp()
    const body = wg.expense()
    await wg.call('POST', '/expenses', body)
    await wg.call('DELETE', `/entries/${body.id}?version=1`)
    await wg.leave('Caro', TODAY, START)
    const again = await wg.call('POST', '/expenses', body)
    expect([again.statusCode, again.json().deletedAt]).toEqual([200, START.toISOString()])
    expect(await wg.balances()).toEqual({ Anna: 0, Ben: 0 })
  })

  test('eine ID aus einer anderen WG verhält sich wie eine neue', async () => {
    const other = await setUp()
    const foreign = await other.addExpense()
    const wg = await setUp()
    expect((await wg.addExpense({ id: foreign.id, amount: 300 })).amount).toBe(300)
    expect(await wg.balances()).toEqual({ Anna: 200, Ben: -100, Caro: -100 })
    expect(await other.balances()).toEqual({ Anna: 6000, Ben: -3000, Caro: -3000 })
  })
})

describe('Ändern und Löschen', () => {
  test('der Verlauf zeigt wer, wann, vorher und nachher', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    expect(await wg.history(id)).toEqual([])

    const later = new Date('2027-01-11T12:00:00Z')
    t.setNow(later)
    const split = { mode: 'equal', memberIds: [wg.id.Ben, wg.id.Caro].sort() }
    const content = { date: '2027-01-09', description: 'Grosseinkauf', amount: 5000, payerId: wg.id.Ben, split }
    const edited = await wg.call('PUT', `/entries/${id}`, { ...content, kind: 'expense', version: 1 }, 'Ben')
    const shares = split.memberIds.map((memberId) => ({ memberId, amount: 2500 }))
    const after = { ...content, toId: null, direction: null, shares }
    expect([edited.statusCode, edited.json()]).toEqual([
      200,
      expect.objectContaining({ ...after, version: 2, createdBy: wg.id.Anna, createdAt: START.toISOString() }),
    ])
    expect(await wg.balances()).toEqual({ Anna: 0, Ben: 2500, Caro: -2500 })

    const deleted = await wg.call('DELETE', `/entries/${id}?version=2`, undefined, 'Caro')
    expect([deleted.statusCode, deleted.body]).toEqual([204, ''])
    expect(await wg.balances()).toEqual({ Anna: 0, Ben: 0, Caro: 0 })
    expect((await wg.call('GET', '/entries')).json().entries).toEqual([])

    const before = {
      date: TODAY,
      description: 'Einkauf',
      amount: 9000,
      payerId: wg.id.Anna,
      toId: null,
      direction: null,
      split: { mode: 'equal', memberIds: Object.values(wg.id).sort() },
      shares: Object.values(wg.id).sort().map((memberId) => ({ memberId, amount: 3000 })),
    }
    const at = later.toISOString()
    expect(await wg.history(id)).toEqual([
      { actorId: wg.id.Ben, actorName: 'Ben', at, before, after },
      { actorId: wg.id.Caro, actorName: 'Caro', at, before: after, after: null },
    ])
  })

  test('ein Eintrag des Systems hat keine Person', async () => {
    const wg = await setUp()
    const entry = await wg.addExpense()
    const { date, description, amount, payerId, toId, direction, split, shares } = entry
    const before = { date, description, amount, payerId, toId, direction, split, shares }
    await t.db.insert(entryHistory).values({ householdId: wg.householdId, entryId: entry.id, at: START, before })
    expect(await wg.history(entry.id)).toEqual([
      { actorId: null, actorName: null, at: START.toISOString(), before, after: null },
    ])
  })

  test('eine Zahlung ändern', async () => {
    const wg = await setUp()
    const { id } = await wg.addPayment()
    const put = (changes: Payload) => {
      const { id: _, ...content } = wg.payment({ description: 'Bar', ...changes })
      return wg.call('PUT', `/entries/${id}`, { ...content, kind: 'payment', version: 1 })
    }
    expect(code(await put({ toId: wg.id.Ben }))).toEqual([400, 'SAME_MEMBER'])
    expect(code(await put({ date: '2027-01-11' }))).toEqual([400, 'DATE_IN_FUTURE'])
    expect((await put({ amount: 100, toId: wg.id.Caro })).statusCode).toBe(200)
    expect(await wg.balances()).toEqual({ Anna: 0, Ben: 100, Caro: -100 })
  })

  test('die Regeln für neue Ausgaben gelten auch beim Ändern', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    const put = async (changes: Payload) => {
      const { id: _, ...content } = wg.expense(changes)
      return code(await wg.call('PUT', `/entries/${id}`, { ...content, kind: 'expense', version: 1 }))
    }
    expect(await put({ date: '2026-12-31' })).toEqual([400, 'NOT_MEMBER_ON_DATE'])
    expect(await put({ payerId: randomUUID() })).toEqual([400, 'UNKNOWN_MEMBER'])
    expect(await put({ split: { mode: 'exact', shares: [{ memberId: wg.id.Ben, amount: 1 }] } })).toEqual([
      400,
      'SHARE_SUM_MISMATCH',
    ])
    expect(await put({ date: undefined })).toEqual([400, 'VALIDATION_ERROR'])
    expect(await wg.history(id)).toEqual([])
  })

  test('Speichern ohne Änderung hinterlässt keine Spur', async () => {
    const wg = await setUp()
    const { id, ...content } = wg.expense()
    const created = await wg.addExpense({ id, ...content })
    const same = { ...content, split: { mode: 'equal', memberIds: Object.values(wg.id).reverse() } }
    const res = await wg.call('PUT', `/entries/${id}`, { ...same, kind: 'expense', version: 1 })
    expect([res.statusCode, res.json()]).toEqual([200, created])
    expect(await wg.history(id)).toEqual([])
  })

  test('ein veralteter Stand wird abgewiesen, auch bei gleichzeitigen Änderungen', async () => {
    const wg = await setUp()
    const { id, ...content } = wg.expense()
    await wg.addExpense({ id, ...content })
    const put = (amount: number, version: number) =>
      wg.call('PUT', `/entries/${id}`, { ...content, amount, kind: 'expense', version })
    const both = await Promise.all([put(300, 1), put(600, 1)])
    expect(both.map(code).sort()).toEqual([[200, undefined], [409, 'ENTRY_CHANGED']])
    expect(code(await put(900, 1))).toEqual([409, 'ENTRY_CHANGED'])
    expect(code(await wg.call('DELETE', `/entries/${id}?version=1`))).toEqual([409, 'ENTRY_CHANGED'])
    expect(await wg.history(id)).toHaveLength(1)
    expect((await wg.call('DELETE', `/entries/${id}?version=2`)).statusCode).toBe(204)
    expect(code(await put(900, 3))).toEqual([404, 'NOT_FOUND'])
    expect(code(await wg.call('DELETE', `/entries/${id}?version=3`))).toEqual([404, 'NOT_FOUND'])
    expect(await wg.history(id)).toHaveLength(2)
  })

  test('Löschen ohne Version: 400', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    expect(code(await wg.call('DELETE', `/entries/${id}`))).toEqual([400, 'VALIDATION_ERROR'])
    expect(code(await wg.call('DELETE', `/entries/${id}?version=99999999999`))).toEqual([409, 'ENTRY_CHANGED'])
  })

  test('die Art bleibt, wie sie ist', async () => {
    const wg = await setUp()
    const expense = await wg.addExpense()
    const payment = await wg.addPayment()
    const { id: _, ...asPayment } = wg.payment({ description: '' })
    const { id: __, ...asExpense } = wg.expense()
    const put = async (id: string, content: Payload) => code(await wg.call('PUT', `/entries/${id}`, { ...content, version: 1 }))
    expect(await put(expense.id, { ...asPayment, kind: 'payment' })).toEqual([409, 'KIND_FIXED'])
    expect(await put(payment.id, { ...asExpense, kind: 'expense' })).toEqual([409, 'KIND_FIXED'])
    expect(await put(payment.id, { ...asExpense, kind: 'writeOff' })).toEqual([400, 'VALIDATION_ERROR'])
  })

  test('Abschreibungen zählen, sind nicht änderbar und nur durch Admins löschbar', async () => {
    const wg = await setUp()
    await wg.addExpense()
    const id = await wg.addWriteOff()
    expect(await wg.balances()).toEqual({ Anna: 4500, Ben: -4500, Caro: 0 })
    const { id: _, ...content } = wg.expense()
    const put = await wg.call('PUT', `/entries/${id}`, { ...content, kind: 'expense', version: 1 })
    expect(code(put)).toEqual([409, 'KIND_FIXED'])
    const remove = (as: Name) => wg.call('DELETE', `/entries/${id}?version=1`, undefined, as)
    expect(code(await remove('Ben'))).toEqual([403, 'ADMIN_REQUIRED'])
    expect((await remove('Anna')).statusCode).toBe(204)
    expect(await wg.balances()).toEqual({ Anna: 6000, Ben: -3000, Caro: -3000 })
    expect((await wg.history(id))[0]).toMatchObject({ before: { direction: 'debt', payerId: wg.id.Caro }, after: null })
  })

  test('Buchungen einer anderen WG: 404', async () => {
    const { id } = await (await setUp()).addExpense()
    const wg = await setUp()
    const { id: _, ...content } = wg.expense()
    for (const res of [
      await wg.call('PUT', `/entries/${id}`, { ...content, kind: 'expense', version: 1 }),
      await wg.call('DELETE', `/entries/${id}?version=1`),
      await wg.call('GET', `/entries/${id}/history`),
    ]) {
      expect(code(res)).toEqual([404, 'NOT_FOUND'])
    }
  })

  test('nach dem Auszug: 403', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    await wg.leave('Ben', '2027-01-10')
    t.setNow(new Date('2027-01-11T12:00:00Z'))
    for (const res of [
      await wg.call('GET', '/entries', undefined, 'Ben'),
      await wg.call('GET', '/balances', undefined, 'Ben'),
      await wg.call('POST', '/expenses', wg.expense(), 'Ben'),
      await wg.call('DELETE', `/entries/${id}?version=1`, undefined, 'Ben'),
    ]) {
      expect(code(res)).toEqual([403, 'MOVED_OUT'])
    }
  })
})

test('eine Buchung lässt sich 200-mal ändern und danach noch löschen', async () => {
  const wg = await setUp()
  const { id } = await wg.addExpense()
  const change = (version: number) =>
    wg.call('PUT', `/entries/${id}`, { ...wg.expense({ description: `Fassung ${version}` }), id: undefined, kind: 'expense', version })
  await t.db.update(entries).set({ version: 200 }).where(eq(entries.id, id))
  expect((await change(200)).statusCode).toBe(200)
  expect(code(await change(201))).toEqual([409, 'TOO_MANY_CHANGES'])
  expect((await wg.call('DELETE', `/entries/${id}?version=201`)).statusCode).toBe(204)
})

describe('Eine einzelne Buchung', () => {
  test('sieht aus wie in der Liste, auch gelöscht', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    const get = () => wg.call('GET', `/entries/${id}`)
    const listed = async (query = '') => (await wg.call('GET', `/entries${query}`)).json().entries[0]
    expect((await get()).json()).toEqual(await listed())
    await wg.call('DELETE', `/entries/${id}?version=1`, undefined, 'Ben')
    expect((await get()).json()).toEqual(await listed('?deleted=true'))
    expect((await get()).json()).toMatchObject({ deletedBy: wg.id.Ben, deletedByName: 'Ben' })
  })

  test('404 für unbekannte Buchungen und solche einer anderen WG', async () => {
    const wg = await setUp()
    const other = await setUp()
    const { id } = await other.addExpense()
    for (const entryId of [id, randomUUID()]) {
      expect((await wg.call('GET', `/entries/${entryId}`)).statusCode).toBe(404)
    }
    const { headers } = wg.members.Anna
    const res = await t.app.inject({ url: `/api/v1/households/${other.householdId}/entries/${id}`, headers })
    expect(res.statusCode).toBe(404)
  })

  test('Ausgezogene sehen nur, was in ihrer offenen Schlussabrechnung steht', async () => {
    const wg = await setUp()
    const own = await wg.addExpense()
    const foreign = await wg.addExpense({ split: { mode: 'equal', memberIds: [wg.id.Anna, wg.id.Ben] } })
    const deleted = await wg.addExpense()
    await wg.call('DELETE', `/entries/${deleted.id}?version=1`)
    await wg.leave('Caro', '2027-01-20')
    t.setNow(new Date('2027-02-01T12:00:00Z'))
    const status = async ({ id }: { id: string }) => (await wg.call('GET', `/entries/${id}`, undefined, 'Caro')).statusCode
    expect([await status(own), await status(foreign), await status(deleted)]).toEqual([200, 404, 404])
    await wg.leave('Caro', '2027-01-20', t.now())
    expect(await status(own)).toBe(404)
  })
})

describe('Liste und Salden', () => {
  test('neuestes Datum zuerst, dann zuletzt erfasst, in Seiten zu 50 ohne Lücken', async () => {
    const wg = await setUp()
    const expected: string[] = []
    for (let i = 0; i < 101; i++) {
      const { id } = await wg.addExpense({ date: i < 60 ? TODAY : '2027-01-05' })
      expected.push(id)
    }
    const sorted = [...expected.slice(0, 60).reverse(), ...expected.slice(60).reverse()]
    const page = async (cursor?: string) =>
      (await wg.call('GET', `/entries${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`)).json()
    const first = await page()
    expect(first.entries.map((e: { id: string }) => e.id)).toEqual(sorted.slice(0, 50))

    // Neither a new entry nor a deleted or moved last one disturbs the next page.
    await wg.addExpense()
    const last = first.entries.at(-1)
    const { id: _, ...content } = wg.expense({ date: '2027-01-02' })
    await wg.call('PUT', `/entries/${last.id}`, { ...content, kind: 'expense', version: 1 })
    await wg.call('DELETE', `/entries/${last.id}?version=2`)

    const second = await page(first.nextCursor)
    expect(second.entries.map((e: { id: string }) => e.id)).toEqual(sorted.slice(50, 100))
    const third = await page(second.nextCursor)
    expect(third.entries.map((e: { id: string }) => e.id)).toEqual(sorted.slice(100))
    expect(third.nextCursor).toBeNull()
  })

  test('genau 50 Buchungen haben keine zweite Seite; ein kaputter Cursor ergibt 400', async () => {
    const wg = await setUp()
    expect((await wg.call('GET', '/entries')).json()).toEqual({ entries: [], nextCursor: null })
    for (let i = 0; i < 50; i++) await wg.addPayment()
    const { entries: rows, nextCursor } = (await wg.call('GET', '/entries')).json()
    expect([rows.length, nextCursor]).toEqual([50, null])
    for (const cursor of ['x', `2027-02-30_${randomUUID()}`, `0000-01-01_${randomUUID()}`, `${TODAY}_1`]) {
      expect(code(await wg.call('GET', `/entries?cursor=${cursor}`))).toEqual([400, 'VALIDATION_ERROR'])
    }
  })

  test('gelöschte Buchungen: zuletzt gelöschte zuerst, mit Person und Zeitpunkt, in Seiten zu 50', async () => {
    const wg = await setUp()
    const list = async (query = '') => (await wg.call('GET', `/entries?deleted=true${query}`)).json()
    const kept = await wg.addExpense()
    expect(await list()).toEqual({ entries: [], nextCursor: null })

    const created = []
    for (let i = 0; i < 51; i++) created.push(await wg.addExpense({ date: i % 2 ? TODAY : '2027-01-05' }))
    // The first 50 at the same moment, the one that was created first a second later by Ben.
    const [first, ...others] = created
    for (const { id } of others) await wg.call('DELETE', `/entries/${id}?version=1`, undefined, 'Caro')
    const later = new Date(START.getTime() + 1000)
    t.setNow(later)
    await wg.call('DELETE', `/entries/${first.id}?version=1`, undefined, 'Ben')

    const page = await list()
    expect(page.entries[0]).toEqual({
      ...first,
      version: 2,
      deletedAt: later.toISOString(),
      deletedBy: wg.id.Ben,
      deletedByName: 'Ben',
    })
    expect(page.entries[1]).toMatchObject({ deletedBy: wg.id.Caro, deletedByName: 'Caro' })
    const next = await list(`&cursor=${page.nextCursor}`)
    const ids = [...page.entries, ...next.entries].map((e: { id: string }) => e.id)
    expect(ids).toEqual([first.id, ...others.map((e) => e.id).reverse()])
    expect([page.entries.length, next.nextCursor]).toEqual([50, null])

    expect((await wg.call('GET', '/entries?deleted=false')).json().entries).toEqual([kept])
    expect(code(await wg.call('GET', '/entries?deleted=x'))).toEqual([400, 'VALIDATION_ERROR'])
    expect((await (await setUp()).call('GET', '/entries?deleted=true')).json().entries).toEqual([])
  })

  test('Salden mit Status und Vorschlägen; Ausgezogene nur mit offenem Saldo', async () => {
    const wg = await setUp()
    await wg.addExpense({ split: { mode: 'equal', memberIds: [wg.id.Anna, wg.id.Caro] } })
    await wg.leave('Ben', '2027-01-20')
    await wg.leave('Caro', '2027-01-20')
    const get = async () => (await wg.call('GET', '/balances')).json()
    expect((await get()).balances).toHaveLength(3)

    t.setNow(new Date('2027-02-05T12:00:00Z'))
    const open = await get()
    expect(open.balances).toHaveLength(2)
    expect(open).toEqual({
      balances: expect.arrayContaining([
        { memberId: wg.id.Anna, name: 'Anna', status: 'active', balance: 4500 },
        { memberId: wg.id.Caro, name: 'Caro', status: 'movedOut', balance: -4500 },
      ]),
      suggestions: [{ fromId: wg.id.Caro, toId: wg.id.Anna, amount: 4500 }],
    })
    await wg.addPayment({ payerId: wg.id.Caro, amount: 4500 })
    expect(await get()).toEqual({
      balances: [{ memberId: wg.id.Anna, name: 'Anna', status: 'active', balance: 0 }],
      suggestions: [],
    })
  })

  test('loadBalances rechnet auch ohne Row-Level Security nur mit der eigenen WG', async () => {
    const [wg, other] = [await setUp(), await setUp()]
    const { id } = await wg.addExpense()
    await other.addExpense({ id, amount: 300 })
    const balances = await t.db.transaction((tx) => loadBalances(tx, wg.householdId))
    expect(balances).toEqual(new Map([[wg.id.Anna, 6000], [wg.id.Ben, -3000], [wg.id.Caro, -3000]]))
  })

  test('die Währung steht fest, sobald etwas gebucht wurde, auch wenn es gelöscht ist', async () => {
    const wg = await setUp()
    const patch = async (payload: Payload) => {
      const res = await wg.call('PATCH', '', payload)
      return [res.statusCode, res.json().currency ?? res.json().error.code]
    }
    expect(await patch({ currency: 'EUR' })).toEqual([200, 'EUR'])
    const { id } = await wg.addExpense()
    await wg.call('DELETE', `/entries/${id}?version=1`)
    expect(await patch({ currency: 'CHF' })).toEqual([409, 'CURRENCY_FIXED'])
    expect(await patch({ currency: 'EUR', name: 'Neu' })).toEqual([200, 'EUR'])
  })
})

describe('Die Datenbank weist widersprüchliche Buchungen ab', () => {
  type Rows = { entry?: Payload; shares?: { memberId: string; amount: number }[] }

  const insert = (wg: Awaited<ReturnType<typeof setUp>>, { entry = {}, shares }: Rows) =>
    t.db.transaction(async (tx) => {
      const id = randomUUID()
      const row = { id, householdId: wg.householdId, kind: 'expense', date: TODAY, description: 'x', amount: 100 }
      const values = { ...row, payerId: wg.id.Anna, split: wg.all, createdAt: START, ...entry }
      await tx.insert(entries).values(values as typeof entries.$inferInsert)
      const rows = (shares ?? [{ memberId: wg.id.Ben, amount: 100 }]).map((s) => ({
        ...s,
        householdId: wg.householdId,
        entryId: id,
      }))
      if (rows.length > 0) await tx.insert(entryShares).values(rows)
    })

  test('eine stimmige Buchung geht durch', async () => {
    await insert(await setUp(), {})
  })

  test.each<[string, (wg: Awaited<ReturnType<typeof setUp>>) => Rows]>([
    ['Anteile zu klein', (wg) => ({ shares: [{ memberId: wg.id.Ben, amount: 99 }] })],
    ['keine Anteile', () => ({ shares: [] })],
    ['Betrag 0', (wg) => ({ entry: { amount: 0 }, shares: [{ memberId: wg.id.Ben, amount: 0 }] })],
    ['Zahlung mit Anteilen', (wg) => ({ entry: { kind: 'payment', split: null, toId: wg.id.Ben } })],
    ['Zahlung an sich', (wg) => ({ entry: { kind: 'payment', split: null, toId: wg.id.Anna }, shares: [] })],
    ['Zahlung ohne Empfänger', () => ({ entry: { kind: 'payment', split: null }, shares: [] })],
    ['Abschreibung ohne Richtung', () => ({ entry: { kind: 'writeOff' } })],
    ['Ausgabe ohne Aufteilung', () => ({ entry: { split: null } })],
    ['Fälligkeit ohne Vorlage', () => ({ entry: { recurringDueOn: TODAY } })],
    ['Vorlage ohne Fälligkeit', () => ({ entry: { recurringId: randomUUID() } })],
  ])('%s', async (_, rows) => {
    const wg = await setUp()
    await expect(insert(wg, rows(wg))).rejects.toThrow()
    expect(await t.db.$count(entries, eq(entries.householdId, wg.householdId))).toBe(0)
  })

  test('Mitglieder einer anderen WG', async () => {
    const [wg, other] = [await setUp(), await setUp()]
    await expect(insert(wg, { entry: { payerId: other.id.Anna } })).rejects.toThrow()
    await expect(insert(wg, { shares: [{ memberId: other.id.Ben, amount: 100 }] })).rejects.toThrow()
  })

  test('dieselbe Fälligkeit einer Vorlage nur einmal', async () => {
    const wg = await setUp()
    const entry = { recurringId: await wg.addTemplate(), recurringDueOn: TODAY }
    await insert(wg, { entry })
    await expect(insert(wg, { entry })).rejects.toThrow()
  })

  test('nachträglich verschobene Beträge, auch mit den Rechten der App', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    const ofEntry = and(eq(entryShares.householdId, wg.householdId), eq(entryShares.entryId, id))
    const inHousehold = (fn: Parameters<typeof withHousehold<unknown>>[2]) =>
      withHousehold(t, { userId: wg.members.Anna.userId, householdId: wg.householdId }, fn)
    await expect(inHousehold((tx) => tx.update(entries).set({ amount: 1 }).where(eq(entries.id, id)))).rejects.toThrow()
    await expect(inHousehold((tx) => tx.update(entryShares).set({ amount: 1 }).where(ofEntry))).rejects.toThrow()
    await expect(inHousehold((tx) => tx.delete(entryShares).where(ofEntry))).rejects.toThrow()
    for (const statement of [sql`delete from entries`, sql`delete from entry_history`, sql`update entry_history set at = now()`]) {
      await expect(inHousehold((tx) => tx.execute(statement))).rejects.toMatchObject({ cause: { code: '42501' } })
    }
    expect(await wg.balances()).toEqual({ Anna: 6000, Ben: -3000, Caro: -3000 })
  })

  test('ein Anteil lässt sich nicht zu einer anderen Buchung verschieben, die danach stimmt', async () => {
    const wg = await setUp()
    const [from, to] = [await wg.addExpense(), await wg.addExpense()]
    const share = (entryId: string) =>
      and(eq(entryShares.entryId, entryId), eq(entryShares.memberId, wg.id.Ben), eq(entryShares.householdId, wg.householdId))
    const move = t.db.transaction(async (tx) => {
      await tx.delete(entryShares).where(share(to.id))
      await tx.update(entryShares).set({ entryId: to.id }).where(share(from.id))
    })
    await expect(move).rejects.toMatchObject({ cause: { code: '23514' } })
    const ctx = { userId: wg.members.Anna.userId, householdId: wg.householdId }
    const asApp = withHousehold(t, ctx, (tx) => tx.update(entryShares).set({ entryId: to.id }).where(share(from.id)))
    await expect(asApp).rejects.toMatchObject({ cause: { code: '42501' } })
  })

  test('eine ganze WG lässt sich mitsamt Buchungen löschen', async () => {
    const wg = await setUp()
    const { id } = await wg.addExpense()
    await wg.addPayment()
    await wg.call('DELETE', `/entries/${id}?version=1`)
    await t.db.delete(households).where(eq(households.id, wg.householdId))
    for (const table of [entries, entryShares, entryHistory, memberships]) {
      expect(await t.db.$count(table, eq(table.householdId, wg.householdId))).toBe(0)
    }
  })
})
