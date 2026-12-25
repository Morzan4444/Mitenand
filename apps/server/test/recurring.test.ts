import { randomUUID } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import { entries, households, memberships, recurringExpenses, recurringRequests, sessions } from '../src/db/schema.js'
import { withHouseholdAsSystem } from '../src/households/access.js'
import { bookDueExpenses } from '../src/recurring/service.js'
import { MINUTE } from '../src/units.js'
import { createHousehold, createTestApp } from './helpers.js'

const noon = (day: string) => new Date(`${day}T12:00:00Z`)
const TODAY = '2027-01-10'

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: noon(TODAY) })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(async () => {
  t.setNow(noon(TODAY))
  await t.db.delete(households)
})

type Name = 'Anna' | 'Ben' | 'Caro'
type Payload = Record<string, unknown>

/** A household of three who have all lived there since the beginning of 2025. */
async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2025-01-01' }).where(eq(memberships.householdId, householdId))
  // The tests move through more time than a session lasts.
  await t.db.update(sessions).set({ expiresAt: noon('2030-01-01') })
  const id = { Anna: members.Anna.membershipId, Ben: members.Ben.membershipId, Caro: members.Caro.membershipId }
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: Payload, as: Name = 'Anna') =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  const template = (changes: Payload = {}) => ({
    id: randomUUID(),
    description: 'Miete',
    amount: 9000,
    payerId: id.Anna,
    split: { mode: 'equal', memberIds: 'all' },
    rhythm: { unit: 'month', interval: 1 },
    startOn: '2027-01-31',
    ...changes,
  })
  const ok = async (...args: Parameters<typeof call>) => {
    const res = await call(...args)
    expect([res.statusCode, res.body]).toEqual([args[0] === 'POST' && args[1] === '/recurring' ? 201 : 200, res.body])
    return res.json()
  }
  const rows = () =>
    t.db.select().from(entries).where(eq(entries.householdId, householdId)).orderBy(asc(entries.date), asc(entries.seq))
  return {
    householdId,
    members,
    id,
    call,
    ok,
    template,
    rows,
    add: (changes?: Payload) => ok('POST', '/recurring', template(changes)),
    list: () => ok('GET', '/recurring'),
    dates: async () => (await rows()).map((row) => row.date),
    leave: (name: Name, leftOn: string, closedAt: Date | null = null) =>
      t.db.update(memberships).set({ leftOn, closedAt }).where(eq(memberships.id, id[name])),
    joined: (name: Name, joinedOn: string) =>
      t.db.update(memberships).set({ joinedOn }).where(eq(memberships.id, id[name])),
  }
}

type Wg = Awaited<ReturnType<typeof setUp>>
const code = (res: Awaited<ReturnType<Wg['call']>>) => [res.statusCode, res.json().error?.code]
const participants = (row: { split: unknown } | undefined) => (row?.split as { memberIds: string[] }).memberIds

const bookOn = (day: string) => {
  t.setNow(noon(day))
  return bookDueExpenses(t)
}

describe('Buchen', () => {
  test('Miete am 31.01. wird am 31.01., 28.02. und 31.03. gebucht', async () => {
    const wg = await setUp()
    await wg.add()
    const booked = []
    for (const day of ['2027-01-30', '2027-01-31', '2027-02-27', '2027-02-28', '2027-03-30', '2027-03-31']) {
      booked.push(await bookOn(day))
    }
    expect(booked).toEqual([0, 1, 0, 1, 0, 1])
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
    expect((await wg.ok('GET', '/entries')).entries[0]).toMatchObject({
      kind: 'expense',
      date: '2027-03-31',
      description: 'Miete',
      amount: 9000,
      payerId: wg.id.Anna,
      split: { mode: 'equal', memberIds: Object.values(wg.id).sort() },
      createdBy: null,
    })
  })

  test('drei Monate Ausfall: genau drei Buchungen, auch bei weiteren und parallelen Läufen', async () => {
    const wg = await setUp()
    await wg.add()
    t.setNow(noon('2027-04-15'))
    const counts = await Promise.all([1, 2, 3, 4].map(() => bookDueExpenses(t)))
    expect(counts.reduce((a, b) => a + b)).toBe(3)
    expect(await bookDueExpenses(t)).toBe(0)
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
  })

  test('der Tag richtet sich nach der Zeitzone der WG', async () => {
    const wg = await setUp()
    await wg.add()
    t.setNow(new Date('2027-01-30T22:59:59Z'))
    expect(await bookDueExpenses(t)).toBe(0)
    t.setNow(new Date('2027-01-30T23:00:00Z'))
    expect(await bookDueExpenses(t)).toBe(1)
    expect(await wg.dates()).toEqual(['2027-01-31'])
  })

  test('das Enddatum zählt noch dazu', async () => {
    const wg = await setUp()
    await wg.add({ endOn: '2027-02-28' })
    expect(await bookOn('2027-06-01')).toBe(2)
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28'])
    expect(await wg.list()).toMatchObject([{ nextDueOn: null, pausedReason: null }])
  })

  test('«all» nimmt nur, wer am Buchungsdatum in der WG wohnt', async () => {
    const wg = await setUp()
    await wg.add()
    await wg.leave('Ben', '2027-02-28')
    await wg.joined('Caro', '2027-02-01')
    expect(await bookOn('2027-03-31')).toBe(3)
    expect((await wg.rows()).map(participants)).toEqual([
      [wg.id.Anna, wg.id.Ben].sort(),
      Object.values(wg.id).sort(),
      [wg.id.Anna, wg.id.Caro].sort(),
    ])
  })

  test('«all» lässt Personen mit abgeschlossener Schlussabrechnung weg, notfalls bleibt nur die zahlende', async () => {
    const wg = await setUp()
    await wg.add()
    await wg.leave('Ben', '2027-02-05', noon('2027-02-06'))
    await wg.leave('Caro', '2027-01-20')
    expect(await bookOn('2027-02-06')).toBe(1)
    expect(participants((await wg.rows())[0])).toEqual([wg.id.Anna])
  })

  test('ein Fehler in einer WG verhindert die Buchungen der anderen nicht', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => logged.mockRestore())
    const [zone, first, broken, last] = [await setUp(), await setUp(), await setUp(), await setUp()]
    for (const wg of [zone, first, broken, last]) await wg.add()
    await t.db.update(households).set({ timezone: 'Kaputt' }).where(eq(households.id, zone.householdId))
    await t.db
      .update(recurringExpenses)
      .set({ split: { mode: 'exact', shares: [{ memberId: broken.id.Anna, amount: 1 }] } })
      .where(eq(recurringExpenses.householdId, broken.householdId))
    expect(await bookOn('2027-01-31')).toBe(2)
    expect([await first.dates(), await last.dates()]).toEqual([['2027-01-31'], ['2027-01-31']])
    expect([await zone.dates(), await broken.dates()]).toEqual([[], []])
    expect(logged).toHaveBeenCalledTimes(2)
  })

  test('beendete Vorlagen werden nicht jedes Mal wieder geladen', async () => {
    const wg = await setUp()
    await wg.add({ endOn: '2027-02-15' })
    expect(await bookOn('2027-02-15')).toBe(1)
    expect(await bookOn('2027-02-16')).toBe(0)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => logged.mockRestore())
    // Would be reported if the template were looked at.
    await t.db.update(households).set({ timezone: 'Kaputt' })
    expect(await bookOn('2027-02-17')).toBe(0)
    expect(logged).not.toHaveBeenCalled()
  })

  test('ein Abbruchsignal beendet den Lauf', async () => {
    const wg = await setUp()
    await wg.add()
    t.setNow(noon('2027-01-31'))
    expect(await bookDueExpenses(t, AbortSignal.abort())).toBe(0)
    expect(await wg.dates()).toEqual([])
  })
})

describe('Pausieren und fortsetzen', () => {
  const only = (memberId: string) => ({ mode: 'equal', memberIds: [memberId] })

  test('zahlende Person ausgezogen: pausiert mit PAYER_LEFT, ohne zu buchen', async () => {
    const wg = await setUp()
    await wg.add()
    await wg.leave('Anna', '2027-01-30')
    expect(await bookOn('2027-02-28')).toBe(0)
    const [template] = await wg.ok('GET', '/recurring', undefined, 'Ben')
    expect(template).toMatchObject({ pausedReason: 'PAYER_LEFT', nextDueOn: '2027-01-31' })
    expect(await wg.dates()).toEqual([])
  })

  test.each<[string, (id: Wg['id']) => Payload]>([
    ['feste Beträge', (id) => ({ mode: 'exact', shares: [{ memberId: id.Ben, amount: 9000 }, { memberId: id.Anna, amount: 0 }] })],
    ['Anteile', (id) => ({ mode: 'weights', weights: [{ memberId: id.Ben, weight: 2 }, { memberId: id.Anna, weight: 1 }] })],
    ['gewählte Personen', (id) => ({ mode: 'equal', memberIds: [id.Ben, id.Anna] })],
  ])('%s mit ausgezogener Person: pausiert mit SPLIT_INVALID, ohne zu buchen', async (_, split) => {
    const wg = await setUp()
    await wg.add({ split: split(wg.id) })
    await wg.leave('Ben', '2027-01-30')
    expect(await bookOn('2027-01-31')).toBe(0)
    expect(await wg.list()).toMatchObject([{ pausedReason: 'SPLIT_INVALID' }])
    expect(await wg.dates()).toEqual([])
  })

  test('eine abgeschlossene Schlussabrechnung pausiert auch für Termine vor dem Auszug', async () => {
    const wg = await setUp()
    await wg.add({ payerId: wg.id.Ben })
    await wg.add({ split: only(wg.id.Ben), description: 'Zimmer' })
    await wg.leave('Ben', '2027-02-05', noon('2027-02-06'))
    expect(await bookOn('2027-02-06')).toBe(0)
    expect((await wg.list()).map((r: Payload) => r.pausedReason)).toEqual(['PAYER_LEFT', 'SPLIT_INVALID'])
  })

  test('bucht die Termine vor dem Auszug und pausiert beim ersten danach', async () => {
    const wg = await setUp()
    await wg.add({ payerId: wg.id.Ben })
    await wg.leave('Ben', '2027-03-01')
    expect(await bookOn('2027-05-01')).toBe(2)
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28'])
    expect(await wg.list()).toMatchObject([{ pausedReason: 'PAYER_LEFT', nextDueOn: '2027-03-31' }])
  })

  async function pausedSinceJanuary() {
    const wg = await setUp()
    const { id } = await wg.add({ payerId: wg.id.Ben })
    await wg.leave('Ben', '2027-01-30')
    await bookOn('2027-03-15')
    return { ...wg, path: `/recurring/${id}` }
  }

  test('nach einer Korrektur trägt resume die ausgelassenen Termine nach', async () => {
    const wg = await pausedSinceJanuary()
    expect(code(await wg.call('POST', `${wg.path}/resume`))).toEqual([409, 'PAYER_LEFT'])
    expect(await wg.ok('PATCH', wg.path, { payerId: wg.id.Caro })).toMatchObject({ pausedReason: 'PAYER_LEFT' })
    expect(await wg.dates()).toEqual([])

    const resumed = await wg.ok('POST', `${wg.path}/resume`)
    expect(resumed).toMatchObject({ pausedReason: null, nextDueOn: '2027-03-31' })
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28'])
    expect(await bookDueExpenses(t)).toBe(0)
  })

  test('eine Pause behält ihre ausgelassenen Termine, auch wenn sich der Rhythmus zweimal ändert', async () => {
    const wg = await pausedSinceJanuary()
    const week = { unit: 'week', interval: 1 }
    const changes = { payerId: wg.id.Caro, rhythm: week, startOn: '2027-03-15' }
    expect(await wg.ok('PATCH', wg.path, changes)).toMatchObject({ nextDueOn: '2027-01-31' })
    // The first weekly date is due by now, as is the one of the week after.
    t.setNow(noon('2027-03-22'))
    await wg.ok('PATCH', wg.path, { rhythm: { unit: 'month', interval: 1 } })
    expect(await wg.dates()).toEqual([])
    expect(await wg.ok('POST', `${wg.path}/resume`)).toMatchObject({ pausedReason: null, nextDueOn: '2027-04-15' })
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28', '2027-03-15', '2027-03-22'])
    expect(await bookDueExpenses(t)).toBe(0)
  })

  test('skipMissed lässt auch Termine eines früheren Rhythmus weg, nur den von heute nicht', async () => {
    const wg = await pausedSinceJanuary()
    t.setNow(noon('2027-03-31'))
    await wg.ok('PATCH', wg.path, { payerId: wg.id.Caro, rhythm: { unit: 'year', interval: 1 } })
    const resumed = await wg.ok('POST', `${wg.path}/resume`, { skipMissed: true })
    expect(resumed).toMatchObject({ pausedReason: null, nextDueOn: '2028-01-31' })
    expect(await wg.dates()).toEqual(['2027-03-31'])
  })

  test('mit skipMissed geht es mit dem ersten Termin ab heute weiter', async () => {
    const wg = await pausedSinceJanuary()
    t.setNow(noon('2027-03-31'))
    await wg.ok('PATCH', wg.path, { payerId: wg.id.Caro })
    // Not a member on the missed dates, which do not matter here.
    await wg.joined('Caro', '2027-03-01')
    expect(code(await wg.call('POST', `${wg.path}/resume`))).toEqual([409, 'PAYER_LEFT'])
    const resumed = await wg.ok('POST', `${wg.path}/resume`, { skipMissed: true })
    expect(resumed).toMatchObject({ pausedReason: null, nextDueOn: '2027-04-30' })
    expect(await wg.dates()).toEqual(['2027-03-31'])
  })

  test('resume pausiert erneut, wenn ein späterer Termin nicht geht', async () => {
    const wg = await pausedSinceJanuary()
    await wg.ok('PATCH', wg.path, { payerId: wg.id.Caro })
    await wg.leave('Caro', '2027-02-10')
    const resumed = await wg.ok('POST', `${wg.path}/resume`)
    expect(resumed).toMatchObject({ pausedReason: 'PAYER_LEFT', nextDueOn: '2027-02-28' })
    expect(await wg.dates()).toEqual(['2027-01-31'])
  })

  test('Ändern und Fortsetzen in einem Aufruf: neuer Inhalt für die ausgelassenen Termine', async () => {
    const wg = await pausedSinceJanuary()
    const changed = await wg.ok('PATCH', wg.path, { payerId: wg.id.Caro, amount: 6000, resume: {} })
    expect(changed).toMatchObject({ amount: 6000, pausedReason: null, nextDueOn: '2027-03-31' })
    expect((await wg.rows()).map(({ date, amount }) => [date, amount])).toEqual([['2027-01-31', 6000], ['2027-02-28', 6000]])
    // Repeating it, because the answer got lost, books nothing twice.
    expect(await wg.ok('PATCH', wg.path, { payerId: wg.id.Caro, amount: 6000, resume: {} })).toEqual(changed)
    expect(await wg.rows()).toHaveLength(2)
  })

  test('geht das Fortsetzen nicht, bleibt auch der Inhalt unverändert', async () => {
    const wg = await pausedSinceJanuary()
    const before = await wg.list()
    const split = { mode: 'equal', memberIds: [wg.id.Ben] }
    for (const changes of [{ amount: 6000 }, { amount: 6000, payerId: wg.id.Caro, split }]) {
      expect((await wg.call('PATCH', wg.path, { ...changes, resume: {} })).statusCode).toBe(409)
      expect(await wg.list()).toEqual(before)
    }
    expect(await wg.dates()).toEqual([])
    // With the old amount and without the missed dates.
    t.setNow(noon('2027-03-31'))
    const resumed = await wg.ok('PATCH', wg.path, { amount: 9000, payerId: wg.id.Caro, resume: { skipMissed: true } })
    expect(resumed).toMatchObject({ amount: 9000, pausedReason: null })
    expect((await wg.rows()).map(({ date, amount }) => [date, amount])).toEqual([['2027-03-31', 9000]])
  })

  test('resume ohne Pause ändert nichts, auch gleichzeitig', async () => {
    const wg = await pausedSinceJanuary()
    await wg.ok('PATCH', wg.path, { payerId: wg.id.Caro })
    await Promise.all([1, 2, 3].map(() => wg.ok('POST', `${wg.path}/resume`)))
    await wg.ok('POST', `${wg.path}/resume`, { skipMissed: true })
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28'])
  })
})

describe('Vorlagen verwalten', () => {
  test('alle Mitglieder dürfen anlegen, und die Vorlage zeigt den nächsten Termin', async () => {
    const wg = await setUp()
    const input = wg.template({ description: ' Internet ' })
    const created = await wg.ok('POST', '/recurring', input, 'Ben')
    expect(created).toEqual({
      ...input,
      description: 'Internet',
      endOn: null,
      pausedReason: null,
      createdBy: wg.id.Ben,
      nextDueOn: '2027-01-31',
    })
    expect(await wg.list()).toEqual([created])
  })

  test('ohne ID: 400', async () => {
    const wg = await setUp()
    expect(code(await wg.call('POST', '/recurring', wg.template({ id: undefined })))).toEqual([400, 'VALIDATION_ERROR'])
  })

  test('wiederholt oder gleichzeitig gesendet entsteht eine Vorlage mit einfachen Buchungen', async () => {
    const wg = await setUp()
    const input = wg.template({ startOn: TODAY, split: { mode: 'equal', memberIds: [wg.id.Caro, wg.id.Ben] } })
    const send = (changes: Payload = {}) => wg.call('POST', '/recurring', { ...input, ...changes })
    const all = await Promise.all(Array.from({ length: 4 }, () => send()))
    expect(all.map((res) => res.statusCode).sort()).toEqual([200, 200, 200, 201])
    expect(await wg.dates()).toEqual([TODAY])
    const reordered = { split: { mode: 'equal', memberIds: [wg.id.Ben, wg.id.Caro] }, endOn: null }
    expect((await send({ id: input.id.toUpperCase(), ...reordered })).statusCode).toBe(200)
    expect(code(await send({ amount: 1 }))).toEqual([409, 'ID_IN_USE'])
    expect(await wg.list()).toHaveLength(1)
    const requests = await t.db.select().from(recurringRequests)
    const contentHash = expect.stringMatching(/^[0-9a-f]{64}$/)
    expect(requests).toEqual([{ householdId: wg.householdId, id: input.id, contentHash, createdAt: t.now() }])
  })

  test('eine Wiederholung nach einer Änderung liefert den heutigen Stand, nach dem Löschen entsteht nichts neu', async () => {
    const wg = await setUp()
    const input = wg.template({ startOn: TODAY })
    await wg.ok('POST', '/recurring', input)
    const changed = await wg.ok('PATCH', `/recurring/${input.id}`, { amount: 5 })
    const repeated = await wg.call('POST', '/recurring', input)
    expect([repeated.statusCode, repeated.json()]).toEqual([200, changed])
    await wg.call('DELETE', `/recurring/${input.id}`)
    expect(code(await wg.call('POST', '/recurring', input))).toEqual([404, 'NOT_FOUND'])
    expect(await wg.list()).toEqual([])
    expect(await wg.dates()).toEqual([TODAY])
  })

  test('eine ID aus einer anderen WG verhält sich wie eine neue', async () => {
    const [wg, other] = [await setUp(), await setUp()]
    const { id } = await other.add({ startOn: TODAY })
    expect(await wg.add({ id, startOn: TODAY })).toMatchObject({ id, payerId: wg.id.Anna })
    expect([await wg.dates(), await other.dates()]).toEqual([[TODAY], [TODAY]])
  })

  test('ein Start in der Vergangenheit bucht die verpassten Termine sofort', async () => {
    const wg = await setUp()
    expect(await wg.add({ startOn: '2026-11-10' })).toMatchObject({ nextDueOn: '2027-02-10' })
    expect(await wg.dates()).toEqual(['2026-11-10', '2026-12-10', TODAY])
    expect(await bookDueExpenses(t)).toBe(0)
  })

  test('der Start liegt höchstens ein Jahr zurück', async () => {
    const wg = await setUp()
    const res = await wg.call('POST', '/recurring', wg.template({ startOn: '2026-01-09' }))
    expect(code(res)).toEqual([400, 'START_TOO_FAR_BACK'])
    const { id } = await wg.add({ startOn: '2026-01-10', rhythm: { unit: 'year', interval: 1 } })
    expect(await wg.dates()).toEqual(['2026-01-10', TODAY])
    // An old start may stay as it is, but not move further back.
    t.setNow(noon('2027-06-01'))
    await wg.ok('PATCH', `/recurring/${id}`, { startOn: '2026-01-10', amount: 100 })
    expect(code(await wg.call('PATCH', `/recurring/${id}`, { startOn: '2026-01-09' }))).toEqual([400, 'START_TOO_FAR_BACK'])
  })

  test('Änderungen gelten nur für künftige Buchungen', async () => {
    const wg = await setUp()
    const { id } = await wg.add()
    await bookOn('2027-01-31')
    const split = { mode: 'equal', memberIds: [wg.id.Ben, wg.id.Caro] }
    await wg.ok('PATCH', `/recurring/${id}`, { amount: 9500, description: 'Miete neu', payerId: wg.id.Ben, split })
    await bookOn('2027-02-28')
    expect(await wg.rows()).toMatchObject([
      { amount: 9000, description: 'Miete', payerId: wg.id.Anna, version: 1 },
      { amount: 9500, description: 'Miete neu', payerId: wg.id.Ben },
    ])
  })

  test('eine gelöschte oder verschobene Buchung entsteht nicht neu', async () => {
    const wg = await setUp()
    await wg.add()
    await bookOn('2027-02-28')
    const [january, february] = await wg.rows()
    expect((await wg.call('DELETE', `/entries/${january!.id}?version=1`)).statusCode).toBe(204)
    await t.db.update(entries).set({ date: '2027-02-20' }).where(eq(entries.id, february!.id))
    expect(await bookDueExpenses(t)).toBe(0)
    expect(await wg.rows()).toHaveLength(2)
  })

  test('ein anderer Rhythmus oder Start bucht nichts bis zum letzten gebuchten Termin', async () => {
    const wg = await setUp()
    const { id } = await wg.add()
    await bookOn('2027-02-28')
    const week = { unit: 'week', interval: 1 }
    const changed = await wg.ok('PATCH', `/recurring/${id}`, { rhythm: week, startOn: '2027-02-15' })
    expect(changed).toMatchObject({ rhythm: week, nextDueOn: '2027-03-01' })
    expect(await wg.ok('PATCH', `/recurring/${id}`, { startOn: '2027-05-01' })).toMatchObject({ nextDueOn: '2027-05-01' })
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28'])
  })

  test('ein vorverlegter Start bucht die neuen verpassten Termine sofort', async () => {
    const wg = await setUp()
    const { id } = await wg.add()
    await wg.ok('PATCH', `/recurring/${id}`, { startOn: '2026-12-05' })
    expect(await wg.dates()).toEqual(['2026-12-05', '2027-01-05'])
  })

  const yearly = { unit: 'year', interval: 1 }
  const monthly = { unit: 'month', interval: 1 }

  test('von jährlich auf monatlich mitten im Jahr: erst ab heute, ohne Nachträge', async () => {
    const wg = await setUp()
    const { id } = await wg.add({ startOn: '2026-03-01', rhythm: yearly })
    expect(await wg.dates()).toEqual(['2026-03-01'])
    expect(await wg.ok('PATCH', `/recurring/${id}`, { rhythm: monthly })).toMatchObject({ nextDueOn: '2027-02-01' })
    expect(await bookDueExpenses(t)).toBe(0)
    expect(await bookOn('2027-02-01')).toBe(1)
    expect(await wg.dates()).toEqual(['2026-03-01', '2027-02-01'])
  })

  test('fällt der neue Rhythmus auf heute, wird heute einmal gebucht', async () => {
    const wg = await setUp()
    const { id } = await wg.add({ startOn: '2026-03-10', rhythm: yearly })
    await wg.ok('PATCH', `/recurring/${id}`, { rhythm: monthly })
    await wg.ok('PATCH', `/recurring/${id}`, { rhythm: { unit: 'week', interval: 1 }, startOn: TODAY })
    expect(await wg.dates()).toEqual(['2026-03-10', TODAY])
  })

  test('eine vor langer Zeit beendete Vorlage geht nach dem Öffnen erst ab heute weiter', async () => {
    const wg = await setUp()
    const { id } = await wg.add({ endOn: '2027-02-28' })
    await bookOn('2027-03-15')
    t.setNow(noon('2029-03-15'))
    expect(await wg.ok('PATCH', `/recurring/${id}`, { endOn: null })).toMatchObject({ nextDueOn: '2029-03-31' })
    expect(await bookDueExpenses(t)).toBe(0)
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28'])
  })

  test('was bereits fällig ist, wird bei einer Änderung noch mit dem alten Inhalt gebucht', async () => {
    const wg = await setUp()
    const { id } = await wg.add()
    t.setNow(noon('2027-02-28'))
    const changes = { amount: 9500, rhythm: yearly, startOn: '2027-03-05' }
    expect(await wg.ok('PATCH', `/recurring/${id}`, changes)).toMatchObject({ amount: 9500, nextDueOn: '2027-03-05' })
    expect(await wg.rows()).toMatchObject([
      { date: '2027-01-31', amount: 9000 },
      { date: '2027-02-28', amount: 9000 },
    ])
  })

  test('zahlende Person am Fälligkeitstag korrigiert: der neue Inhalt gilt, ohne Pause', async () => {
    const wg = await setUp()
    const { id } = await wg.add({ payerId: wg.id.Ben })
    await wg.leave('Ben', '2027-02-10')
    t.setNow(noon('2027-02-28'))
    const changes = { payerId: wg.id.Caro, amount: 9500, rhythm: yearly }
    const changed = await wg.ok('PATCH', `/recurring/${id}`, changes)
    expect(changed).toMatchObject({ pausedReason: null, nextDueOn: '2028-01-31' })
    expect(await wg.rows()).toMatchObject([
      { date: '2027-01-31', payerId: wg.id.Ben, amount: 9000 },
      { date: '2027-02-28', payerId: wg.id.Caro, amount: 9500 },
    ])
  })

  test('hilft die Änderung nicht gegen das Hindernis, pausiert die Vorlage oder wird abgelehnt', async () => {
    const wg = await setUp()
    const { id } = await wg.add({ payerId: wg.id.Ben })
    await wg.leave('Ben', '2027-01-20')
    await wg.leave('Caro', '2027-01-20')
    t.setNow(noon('2027-01-31'))
    expect(code(await wg.call('PATCH', `/recurring/${id}`, { payerId: wg.id.Caro }))).toEqual([409, 'PAYER_LEFT'])
    const changed = await wg.ok('PATCH', `/recurring/${id}`, { amount: 100, rhythm: yearly })
    expect(changed).toMatchObject({ amount: 100, pausedReason: 'PAYER_LEFT', nextDueOn: '2027-01-31' })
    expect(await wg.dates()).toEqual([])
  })

  test('ein vorverlegter Start bucht nach der ersten Buchung nichts mehr nach', async () => {
    const wg = await setUp()
    const { id } = await wg.add()
    await bookOn('2027-02-28')
    expect(await wg.ok('PATCH', `/recurring/${id}`, { startOn: '2026-12-05' })).toMatchObject({ nextDueOn: '2027-03-05' })
    expect(await wg.dates()).toEqual(['2027-01-31', '2027-02-28'])
  })

  test('das Ende lässt sich setzen und entfernen', async () => {
    const wg = await setUp()
    const { id } = await wg.add({ endOn: '2027-01-31' })
    expect(code(await wg.call('PATCH', `/recurring/${id}`, { endOn: '2027-01-30' }))).toEqual([400, 'END_BEFORE_START'])
    await bookOn('2027-02-10')
    expect(await wg.list()).toMatchObject([{ nextDueOn: null }])
    expect(await wg.ok('PATCH', `/recurring/${id}`, { endOn: null })).toMatchObject({ nextDueOn: '2027-02-28' })
  })

  test.each([
    { limit: 2, dropped: 5 },
    { limit: 0, dropped: 0 },
  ])('gemerkte Anfragen mit Grenze $limit: $dropped fallen weg, nie die von vorhandenen Vorlagen', async ({ limit, dropped }) => {
    const before = t.config.LIMIT_TEMPLATES_PER_HOUSEHOLD
    onTestFinished(() => void (t.config.LIMIT_TEMPLATES_PER_HOUSEHOLD = before))
    const wg = await setUp()
    const payloads = Array.from({ length: 24 }, () => wg.template())
    for (const [i, payload] of payloads.entries()) {
      t.setNow(new Date(noon(TODAY).getTime() + i * MINUTE))
      await wg.ok('POST', '/recurring', payload)
      if (i > 0) await wg.call('DELETE', `/recurring/${payload.id}`)
    }
    // Several at once, the oldest first.
    t.config.LIMIT_TEMPLATES_PER_HOUSEHOLD = limit
    t.setNow(new Date(noon(TODAY).getTime() + 60 * MINUTE))
    const { id } = await wg.add()
    const known = (await t.db.select().from(recurringRequests)).map((request) => request.id)
    const kept = [payloads[0]!, ...payloads.slice(1 + dropped)].map((payload) => payload.id)
    expect(known.sort()).toEqual([...kept, id].sort())
    expect((await wg.call('POST', '/recurring', payloads[0])).statusCode).toBe(200)
    expect(code(await wg.call('POST', '/recurring', payloads[1 + dropped]))).toEqual([404, 'NOT_FOUND'])
  })

  test('gelöschte Vorlagen buchen nicht mehr, ihre Buchungen bleiben', async () => {
    const wg = await setUp()
    const { id } = await wg.add()
    const other = await wg.add()
    await bookOn('2027-02-28')
    expect((await wg.call('DELETE', `/recurring/${id}`, undefined, 'Ben')).statusCode).toBe(204)
    await wg.call('DELETE', `/recurring/${other.id}`)
    expect(await bookOn('2027-03-31')).toBe(0)
    const rows = await wg.rows()
    expect(rows).toHaveLength(4)
    for (const row of rows) expect(row).toMatchObject({ recurringId: null, recurringDueOn: null, deletedAt: null })
    expect((await wg.ok('GET', '/balances')).balances).toHaveLength(3)
    expect(code(await wg.call('DELETE', `/recurring/${id}`))).toEqual([404, 'NOT_FOUND'])
    expect(await wg.list()).toEqual([])
  })

  test('nur die Verwaltung durch Mitglieder zählt als Aktivität, nicht das Buchen', async () => {
    const wg = await setUp()
    const activity = async () =>
      (await t.db.select().from(households).where(eq(households.id, wg.householdId)))[0]?.lastActivityAt
    t.setNow(noon('2027-01-11'))
    await wg.add()
    expect(await activity()).toEqual(noon('2027-01-11'))
    await bookOn('2027-01-31')
    expect(await activity()).toEqual(noon('2027-01-11'))
  })

  test.each<[string, (id: Wg['id']) => Payload, number, string]>([
    ['Betrag 0', () => ({ amount: 0 }), 400, 'VALIDATION_ERROR'],
    ['leere Beschreibung', () => ({ description: ' ' }), 400, 'VALIDATION_ERROR'],
    ['Intervall 0', () => ({ rhythm: { unit: 'month', interval: 0 } }), 400, 'VALIDATION_ERROR'],
    ['Intervall 121', () => ({ rhythm: { unit: 'month', interval: 121 } }), 400, 'VALIDATION_ERROR'],
    ['unbekannter Rhythmus', () => ({ rhythm: { unit: 'day', interval: 1 } }), 400, 'VALIDATION_ERROR'],
    ['Ende vor Start', () => ({ endOn: '2027-01-30' }), 400, 'END_BEFORE_START'],
    ['niemand beteiligt', () => ({ split: { mode: 'equal', memberIds: [] } }), 400, 'NO_PARTICIPANTS'],
    [
      'Anteile ergeben nicht den Betrag',
      (id) => ({ split: { mode: 'exact', shares: [{ memberId: id.Ben, amount: 1 }] } }),
      400,
      'SHARE_SUM_MISMATCH',
    ],
    ['unbekannte zahlende Person', () => ({ payerId: randomUUID() }), 400, 'UNKNOWN_MEMBER'],
    ['unbekannte beteiligte Person', () => ({ split: only(randomUUID()) }), 400, 'UNKNOWN_MEMBER'],
    ['ausgezogene zahlende Person', (id) => ({ payerId: id.Caro }), 409, 'PAYER_LEFT'],
    ['ausgezogene beteiligte Person', (id) => ({ split: only(id.Caro) }), 409, 'SPLIT_INVALID'],
  ])('ungültige Vorlage, %s: weder angelegt noch geändert', async (_, changes, status, expected) => {
    const wg = await setUp()
    const valid = await wg.add()
    await wg.leave('Caro', '2027-01-20')
    expect(code(await wg.call('POST', '/recurring', wg.template(changes(wg.id))))).toEqual([status, expected])
    expect(code(await wg.call('PATCH', `/recurring/${valid.id}`, changes(wg.id)))).toEqual([status, expected])
    expect(await wg.list()).toEqual([valid])
  })
  const only = (memberId: string) => ({ mode: 'equal', memberIds: [memberId] })

  test('eine leere Änderung ist ungültig', async () => {
    const wg = await setUp()
    const { id } = await wg.add()
    expect(code(await wg.call('PATCH', `/recurring/${id}`, {}))).toEqual([400, 'VALIDATION_ERROR'])
  })

  test('Vorlagen und Personen anderer WGs sind unerreichbar', async () => {
    const [wg, other] = [await setUp(), await setUp()]
    const foreign = await other.add()
    const path = `/recurring/${foreign.id}`
    for (const res of [
      await wg.call('PATCH', path, { amount: 1 }),
      await wg.call('DELETE', path),
      await wg.call('POST', `${path}/resume`),
    ]) {
      expect(code(res)).toEqual([404, 'NOT_FOUND'])
    }
    expect(code(await wg.call('POST', '/recurring', wg.template({ payerId: other.id.Ben })))).toEqual([400, 'UNKNOWN_MEMBER'])
    expect(await wg.list()).toEqual([])
    expect(await other.list()).toEqual([foreign])
  })
})

describe('Datenbank', () => {
  test('withHouseholdAsSystem sieht nur die Zeilen der angegebenen WG', async () => {
    const [wg, other] = [await setUp(), await setUp()]
    await wg.add()
    await other.add()
    const [role, seen] = await withHouseholdAsSystem(t, wg.householdId, async (tx) => [
      (await tx.execute(sql`select current_user as name`)).rows[0]?.name,
      await tx.select().from(recurringExpenses),
    ])
    expect(role).toBe('wgapp_app')
    expect(seen.map((r) => r.householdId)).toEqual([wg.householdId])
  })

  test('eine ganze WG lässt sich mitsamt Vorlagen und ihren Buchungen löschen', async () => {
    const wg = await setUp()
    await wg.add({ startOn: TODAY })
    await t.db.delete(households).where(eq(households.id, wg.householdId))
    expect(await wg.rows()).toEqual([])
    expect(await t.db.$count(recurringExpenses)).toBe(0)
  })
})
