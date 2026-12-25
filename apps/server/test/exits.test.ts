import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { entries, memberships } from '../src/db/schema.js'
import { bookDueExpenses } from '../src/recurring/service.js'
import { createHousehold, createTestApp, TEST_PASSWORD, whileLocked } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const AFTER = new Date('2027-02-05T12:00:00Z')
const TODAY = '2027-01-10'
const EXIT = '2027-01-31'

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(START))

type Name = 'Anna' | 'Ben' | 'Caro'
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type Payload = Record<string, unknown>

/** Anna is the admin; everybody has lived there since 1 January. */
async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, householdId))
  const id = { Anna: members.Anna.membershipId, Ben: members.Ben.membershipId, Caro: members.Caro.membershipId }
  const call = (method: Method, path: string, payload?: Payload, as: Name = 'Anna') =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  const ok = async (...args: Parameters<typeof call>) => {
    const res = await call(...args)
    expect([res.statusCode, res.body]).toEqual([res.statusCode < 300 ? res.statusCode : 200, expect.any(String)])
    return res.body ? res.json() : undefined
  }
  const equal = (...names: Name[]) => ({ mode: 'equal', memberIds: names.map((name) => id[name]) })
  const wg = {
    householdId,
    members,
    id,
    call,
    ok,
    equal,
    addExpense: (payer: Name, among: Name[], amount: number, date = TODAY) =>
      ok('POST', '/expenses', {
        id: randomUUID(),
        date,
        description: 'Einkauf',
        amount,
        payerId: id[payer],
        split: equal(...among),
      }),
    setExit: (name: Name, leftOn: string, as: Name = 'Anna') => call('PUT', `/members/${id[name]}/exit`, { leftOn }, as),
    withdraw: (name: Name, as: Name = 'Anna') => call('DELETE', `/members/${id[name]}/exit`, undefined, as),
    settlement: (name: Name, as: Name = 'Anna') => call('GET', `/members/${id[name]}/settlement`, undefined, as),
    close: (name: Name, as: Name = 'Anna') => call('POST', `/members/${id[name]}/close`, undefined, as),
    settle: (route: 'write-off' | 'waive', name: Name, payload: Payload, as: Name) =>
      call('POST', `/members/${id[name]}/${route}`, { id: randomUUID(), ...payload }, as),
    async balances(as: Name = 'Anna') {
      const { balances } = await ok('GET', '/balances', undefined, as)
      return Object.fromEntries(balances.map((b: { name: string; balance: number }) => [b.name, b.balance]))
    },
    /** A new membership for somebody who moved out. */
    async rejoin(name: Name): Promise<string> {
      const { code: invite } = await ok('POST', '/invites')
      const { headers } = members[name]
      const res = await t.app.inject({ method: 'POST', url: `/api/v1/invites/${invite}/accept`, headers })
      expect(res.statusCode).toBe(200)
      return res.json().me.id
    },
  }
  return wg
}
type Household = Awaited<ReturnType<typeof setUp>>

/** Caro -45.00, Ben +30.00, Anna +15.00. */
async function withDebt() {
  const wg = await setUp()
  await wg.addExpense('Ben', ['Caro'], 3000)
  await wg.addExpense('Anna', ['Caro'], 1500)
  return wg
}
/** The same, after Caro has moved out. */
async function withDebtor() {
  const wg = await withDebt()
  expect((await wg.setExit('Caro', EXIT)).statusCode).toBe(200)
  t.setNow(AFTER)
  return wg
}
/** Caro moved out and gets 45.00: 30.00 from Ben and 15.00 from Anna. */
async function withCreditor() {
  const wg = await setUp()
  await wg.addExpense('Caro', ['Ben'], 3000)
  await wg.addExpense('Caro', ['Anna'], 1500)
  await wg.setExit('Caro', EXIT)
  t.setNow(AFTER)
  return wg
}

type Response = Awaited<ReturnType<Household['call']>>
const code = (res: Response) => [res.statusCode, res.body ? res.json().error?.code : undefined]
const promote = (wg: Household, name: Name) => wg.ok('PATCH', `/members/${wg.id[name]}`, { role: 'admin' })

describe('Ein Auszug, den ein Admin eingetragen hat', () => {
  const shown = async (wg: Household, name: Name, as: Name = name) =>
    (await wg.ok('GET', '/members', undefined, as)).find((m: { id: string }) => m.id === wg.id[name])
  const FORBIDDEN = [403, 'EXIT_SET_BY_ADMIN']

  test('lässt sich von der Person selbst weder zurücknehmen noch verschieben', async () => {
    const wg = await setUp()
    expect((await wg.setExit('Ben', TODAY)).json()).toMatchObject({ exitSetByAdmin: true })
    expect(code(await wg.withdraw('Ben', 'Ben'))).toEqual(FORBIDDEN)
    expect(code(await wg.setExit('Ben', '2027-01-11', 'Ben'))).toEqual(FORBIDDEN)
    expect(await shown(wg, 'Ben')).toMatchObject({ leftOn: TODAY, exitSetByAdmin: true })
    // Another admin may.
    await promote(wg, 'Caro')
    expect((await wg.setExit('Ben', EXIT, 'Caro')).statusCode).toBe(200)
    expect((await wg.withdraw('Ben', 'Caro')).statusCode).toBe(204)
    expect(await shown(wg, 'Ben')).toMatchObject({ leftOn: null, exitSetByAdmin: false })
  })

  test('bleibt es auch, wenn die Person früher geht', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', EXIT)
    expect((await wg.setExit('Ben', '2027-01-20', 'Ben')).json()).toMatchObject({ exitSetByAdmin: true })
    expect(code(await wg.withdraw('Ben', 'Ben'))).toEqual(FORBIDDEN)
    expect(code(await wg.setExit('Ben', '2027-01-21', 'Ben'))).toEqual(FORBIDDEN)
  })

  test('bleibt es, wenn die Person als Admin dasselbe Datum nochmals speichert', async () => {
    const wg = await setUp()
    await promote(wg, 'Ben')
    await wg.setExit('Ben', EXIT)
    expect((await wg.setExit('Ben', EXIT, 'Ben')).json()).toMatchObject({ exitSetByAdmin: true })
    await wg.ok('PATCH', `/members/${wg.id.Ben}`, { role: 'member' })
    expect(code(await wg.withdraw('Ben', 'Ben'))).toEqual(FORBIDDEN)
  })

  test('wird es auch, wenn die Person dasselbe Datum schon selbst eingetragen hat', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', EXIT, 'Ben')
    const { code: invite } = await wg.ok('POST', '/invites')
    expect((await wg.setExit('Ben', EXIT)).json()).toMatchObject({ exitSetByAdmin: true })
    expect(await wg.ok('GET', '/invites')).toEqual([])
    const accepted = await t.app.inject({ method: 'POST', url: `/api/v1/invites/${invite}/accept`, headers: wg.members.Ben.headers })
    expect(code(accepted)).toEqual([410, 'INVITE_INVALID'])
    expect(code(await wg.withdraw('Ben', 'Ben'))).toEqual(FORBIDDEN)
    expect(code(await wg.setExit('Ben', '2027-02-10', 'Ben'))).toEqual(FORBIDDEN)
    // Saving once more takes nothing back.
    expect((await wg.setExit('Ben', EXIT, 'Ben')).json()).toMatchObject({ exitSetByAdmin: true })
    expect(code(await wg.withdraw('Ben', 'Ben'))).toEqual(FORBIDDEN)
  })

  test('den eigenen nimmt jede Person selbst zurück, auch nach einem zurückgenommenen fremden', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', EXIT)
    await wg.withdraw('Ben')
    expect((await wg.setExit('Ben', EXIT, 'Ben')).json()).toMatchObject({ exitSetByAdmin: false })
    expect((await wg.setExit('Ben', '2027-02-10', 'Ben')).statusCode).toBe(200)
    expect((await wg.withdraw('Ben', 'Ben')).statusCode).toBe(204)
    // An admin decides about their own.
    await promote(wg, 'Caro')
    await wg.setExit('Anna', EXIT, 'Caro')
    expect((await wg.withdraw('Anna', 'Anna')).statusCode).toBe(204)
  })

  test('verhindert nicht, dass die Person ihr Konto löscht', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', EXIT)
    const { headers } = wg.members.Ben
    const payload = { password: TEST_PASSWORD }
    expect((await t.app.inject({ method: 'DELETE', url: '/api/v1/me', headers, payload })).statusCode).toBe(204)
    expect(await shown(wg, 'Ben', 'Anna')).toMatchObject({ leftOn: TODAY })
  })
})

describe('Austritt', () => {
  test('mit offenen Schulden verändert er keinen Saldo', async () => {
    const wg = await withDebt()
    const before = await wg.balances()
    expect(before).toEqual({ Caro: -4500, Ben: 3000, Anna: 1500 })
    expect((await wg.setExit('Caro', EXIT)).json()).toMatchObject({ id: wg.id.Caro, leftOn: EXIT, status: 'active' })
    t.setNow(AFTER)
    expect(await wg.balances()).toEqual(before)
    expect((await wg.settlement('Caro')).json()).toMatchObject({
      status: 'movedOut',
      balance: -4500,
      transfers: [
        { fromId: wg.id.Caro, toId: wg.id.Ben, amount: 3000 },
        { fromId: wg.id.Caro, toId: wg.id.Anna, amount: 1500 },
      ],
    })
  })

  test('bis zum Ende des letzten Tages aktiv, auch wenn er heute ist', async () => {
    const wg = await setUp()
    expect((await wg.setExit('Caro', TODAY)).json().status).toBe('active')
    t.setNow(new Date('2027-01-10T22:59:59Z'))
    expect((await wg.call('GET', '/members', undefined, 'Caro')).statusCode).toBe(200)
    t.setNow(new Date('2027-01-10T23:00:00Z'))
    expect(code(await wg.call('GET', '/members', undefined, 'Caro'))).toEqual([403, 'MOVED_OUT'])
  })

  test('setzen und zurücknehmen dürfen Admins und die Person selbst', async () => {
    const wg = await setUp()
    expect(code(await wg.setExit('Caro', EXIT, 'Ben'))).toEqual([403, 'ADMIN_REQUIRED'])
    expect((await wg.setExit('Caro', EXIT, 'Caro')).statusCode).toBe(200)
    expect(code(await wg.withdraw('Caro', 'Ben'))).toEqual([403, 'ADMIN_REQUIRED'])
    expect((await wg.withdraw('Caro', 'Caro')).statusCode).toBe(204)
    expect((await wg.setExit('Caro', '2027-01-09', 'Anna')).json()).toMatchObject({ status: 'movedOut' })

    // Only an admin corrects the date afterwards, until the settlement is closed.
    expect(code(await wg.setExit('Caro', EXIT, 'Caro'))).toEqual([403, 'MOVED_OUT'])
    expect(code(await wg.withdraw('Caro', 'Caro'))).toEqual([403, 'MOVED_OUT'])
    expect(code(await wg.withdraw('Caro'))).toEqual([409, 'ALREADY_MOVED_OUT'])
    expect((await wg.setExit('Caro', '2027-01-08')).json()).toMatchObject({ leftOn: '2027-01-08' })
    expect((await wg.close('Caro')).statusCode).toBe(200)
    expect(code(await wg.setExit('Caro', EXIT))).toEqual([409, 'MEMBERSHIP_CLOSED'])
    expect(code(await wg.withdraw('Caro'))).toEqual([409, 'MEMBERSHIP_CLOSED'])
    const patch = await wg.call('PATCH', `/members/${wg.id.Caro}`, { joinedOn: '2027-01-02' })
    expect(code(patch)).toEqual([409, 'MEMBERSHIP_CLOSED'])
  })

  test('ungültiges Datum, unbekannte Person, Austritt vor dem Eintritt', async () => {
    const wg = await setUp()
    expect(code(await wg.setExit('Caro', '2027-02-30'))).toEqual([400, 'VALIDATION_ERROR'])
    expect(code(await wg.setExit('Caro', '2026-12-31'))).toEqual([400, 'JOINED_AFTER_LEFT'])
    const foreign = (await setUp()).id.Ben
    for (const id of [foreign, randomUUID()]) {
      for (const res of [
        await wg.call('PUT', `/members/${id}/exit`, { leftOn: EXIT }),
        await wg.call('DELETE', `/members/${id}/exit`),
        await wg.call('GET', `/members/${id}/settlement`),
        await wg.call('POST', `/members/${id}/close`),
        await wg.call('POST', `/members/${id}/write-off`, { id: randomUUID(), amount: 1, split: wg.equal('Ben') }),
        await wg.call('POST', `/members/${id}/waive`, { id: randomUUID(), amount: 1, split: wg.equal('Ben') }),
      ]) {
        expect(code(res)).toEqual([404, 'NOT_FOUND'])
      }
    }
  })

  test('nicht vor einer Ausgabe mit dieser Person; die betroffenen Buchungen stehen dabei', async () => {
    const wg = await setUp()
    const shared = await wg.addExpense('Anna', ['Ben', 'Caro'], 100, '2027-01-08')
    const paid = await wg.addExpense('Caro', ['Ben'], 100, '2027-01-09')
    await wg.addExpense('Anna', ['Ben'], 100, '2027-01-09')
    const deleted = await wg.addExpense('Anna', ['Caro'], 100, '2027-01-10')
    await wg.ok('DELETE', `/entries/${deleted.id}?version=1`)
    const payment = { id: randomUUID(), date: TODAY, amount: 5, payerId: wg.id.Caro, toId: wg.id.Anna }
    await wg.ok('POST', '/payments', payment)

    const refused = await wg.setExit('Caro', '2027-01-07')
    expect(code(refused)).toEqual([409, 'EXPENSES_AFTER_EXIT'])
    expect(refused.json().error).toEqual({
      code: 'EXPENSES_AFTER_EXIT',
      message: expect.any(String),
      entries: [paid, shared],
      more: false,
    })
    expect((await wg.setExit('Caro', '2027-01-08')).json().error.entries).toEqual([paid])
    // Neither the deleted expense nor the payment counts.
    expect((await wg.setExit('Caro', '2027-01-09')).statusCode).toBe(200)
  })

  test('dasselbe gilt für das Eintrittsdatum', async () => {
    const wg = await setUp()
    const expense = await wg.addExpense('Anna', ['Caro'], 100, '2027-01-05')
    const join = (joinedOn: string) => wg.call('PATCH', `/members/${wg.id.Caro}`, { joinedOn })
    const refused = await join('2027-01-06')
    expect(code(refused)).toEqual([409, 'EXPENSES_AFTER_EXIT'])
    expect(refused.json().error.entries).toEqual([expense])
    expect((await join('2027-01-05')).statusCode).toBe(200)
  })

  test('verspätete Rechnungen mit einem Datum vor dem Austritt sind möglich', async () => {
    const wg = await withDebtor()
    await wg.addExpense('Anna', ['Anna', 'Caro'], 1000, '2027-01-20')
    expect(await wg.balances()).toEqual({ Anna: 2000, Ben: 3000, Caro: -5000 })
    const late = await wg.call('POST', '/expenses', {
      id: randomUUID(),
      date: '2027-02-02',
      description: 'Strom',
      amount: 1000,
      payerId: wg.id.Anna,
      split: wg.equal('Caro'),
    })
    expect(code(late)).toEqual([400, 'NOT_MEMBER_ON_DATE'])
  })

  test('zwei Mitgliedschaften derselben Person dürfen sich nicht überschneiden', async () => {
    const wg = await setUp()
    await wg.setExit('Caro', '2027-01-20')
    t.setNow(AFTER)
    const again = await wg.rejoin('Caro')
    expect(code(await wg.setExit('Caro', '2027-02-05'))).toEqual([409, 'MEMBERSHIPS_OVERLAP'])
    expect((await wg.setExit('Caro', '2027-02-04')).statusCode).toBe(200)
    const join = async (joinedOn: string) => code(await wg.call('PATCH', `/members/${again}`, { joinedOn }))
    expect(await join('2027-02-04')).toEqual([409, 'MEMBERSHIPS_OVERLAP'])
    expect((await wg.setExit('Caro', '2027-01-20')).statusCode).toBe(200)
    expect(await join('2027-01-21')).toEqual([200, undefined])
    // As a mere member, Caro cannot change her older membership.
    expect(code(await wg.setExit('Caro', '2027-01-19', 'Caro'))).toEqual([403, 'ADMIN_REQUIRED'])
  })

  test('eine Korrektur hebelt die Höchstzahl der Mitglieder nicht aus', async () => {
    const own = await createTestApp({ now: START, env: { LIMIT_MEMBERS: 2 } })
    onTestFinished(() => own.close())
    const { householdId, members } = await createHousehold(own.app, ['Anna', 'Ben'])
    await own.db.update(memberships).set({ joinedOn: '2027-01-01' })
    const { headers } = members.Anna
    const url = `/api/v1/households/${householdId}/members/${members.Ben.membershipId}/exit`
    const exit = (leftOn: string) => own.app.inject({ method: 'PUT', url, headers, payload: { leftOn } })
    expect((await exit('2027-01-09')).statusCode).toBe(200)
    expect((await exit(TODAY)).json().status).toBe('active')
    expect((await exit('2027-01-09')).statusCode).toBe(200)
    const third = await createHousehold(own.app, ['Dora'])
    const { userId } = third.members.Dora
    await own.db.insert(memberships).values({ householdId, userId, role: 'member', joinedOn: TODAY })
    expect(code(await exit(TODAY))).toEqual([409, 'LIMIT_REACHED'])
    expect((await exit('2027-01-08')).statusCode).toBe(200)
  })
})

describe('Die letzte Admin-Person', () => {
  test('kann nicht austreten, solange andere bleiben, auch nicht auf später', async () => {
    const wg = await setUp()
    for (const leftOn of ['2027-01-09', TODAY, EXIT]) {
      expect(code(await wg.setExit('Anna', leftOn))).toEqual([409, 'LAST_ADMIN'])
    }
    await promote(wg, 'Ben')
    expect((await wg.setExit('Anna', EXIT)).statusCode).toBe(200)
    expect(code(await wg.setExit('Ben', EXIT, 'Ben'))).toEqual([409, 'LAST_ADMIN'])
    expect(code(await wg.call('PATCH', `/members/${wg.id.Ben}`, { role: 'member' }))).toEqual([409, 'LAST_ADMIN'])
  })

  test('kann gehen, wenn sonst niemand länger bleibt; danach bleibt auch niemand ohne Admin zurück', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', '2027-01-20')
    await wg.setExit('Caro', EXIT, 'Caro')
    expect(code(await wg.setExit('Anna', '2027-01-30'))).toEqual([409, 'LAST_ADMIN'])
    expect((await wg.setExit('Anna', EXIT)).statusCode).toBe(200)
    expect(code(await wg.withdraw('Caro', 'Caro'))).toEqual([409, 'LAST_ADMIN'])
    expect(code(await wg.setExit('Caro', '2027-02-01', 'Caro'))).toEqual([409, 'LAST_ADMIN'])
    expect((await wg.withdraw('Anna', 'Anna')).statusCode).toBe(204)
    expect((await wg.withdraw('Caro', 'Caro')).statusCode).toBe(204)
  })

  test('nach ihr tritt niemand mehr in eine WG ohne Admin ein', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const other = await setUp()
    const url = `/api/v1/households/${householdId}`
    const { headers } = members.Anna
    const exit = `${url}/members/${members.Anna.membershipId}/exit`
    expect((await t.app.inject({ method: 'PUT', url: exit, headers, payload: { leftOn: EXIT } })).statusCode).toBe(200)
    const invite = (await t.app.inject({ method: 'POST', url: `${url}/invites`, headers })).json()
    const accept = () =>
      t.app.inject({ method: 'POST', url: `/api/v1/invites/${invite.code}/accept`, headers: other.members.Ben.headers })
    const refused = await accept()
    expect(code(refused)).toEqual([409, 'HOUSEHOLD_WITHOUT_ADMIN'])
    expect(refused.json().error.message).toContain('Einladung')
    expect((await t.app.inject({ method: 'DELETE', url: exit, headers })).statusCode).toBe(204)
    expect((await accept()).statusCode).toBe(200)
  })

  test('zwei Admins treten gleichzeitig aus: eine bleibt', async () => {
    const wg = await setUp()
    await promote(wg, 'Ben')
    const results = await Promise.all([wg.setExit('Anna', EXIT, 'Anna'), wg.setExit('Ben', EXIT, 'Ben')])
    expect(results.map(code).sort()).toEqual([[200, undefined], [409, 'LAST_ADMIN']])
  })
})

describe('Wer inzwischen die Rechte verloren hat', () => {
  /** Sends the request while the household is locked, and changes Ben before the lock is released. */
  async function overtaken(wg: Household, change: Partial<typeof memberships.$inferInsert>, send: () => Promise<Response>) {
    const [res] = await whileLocked(t.db, wg.householdId, [send], (tx) =>
      tx.update(memberships).set(change).where(eq(memberships.id, wg.id.Ben)),
    )
    return code(res!)
  }

  test.each<[string, (wg: Household) => Promise<Response>]>([
    ['Mitglied ändern', (wg) => wg.call('PATCH', `/members/${wg.id.Caro}`, { role: 'admin' }, 'Ben')],
    ['WG ändern', (wg) => wg.call('PATCH', '', { name: 'x' }, 'Ben')],
    ['Einladung erstellen', (wg) => wg.call('POST', '/invites', undefined, 'Ben')],
    ['Austritt setzen', (wg) => wg.setExit('Caro', EXIT, 'Ben')],
    ['Abrechnung abschliessen', (wg) => wg.close('Caro', 'Ben')],
  ])('%s: 403', async (_, send) => {
    const wg = await setUp()
    await promote(wg, 'Ben')
    expect(await overtaken(wg, { role: 'member' }, () => send(wg))).toEqual([403, 'ADMIN_REQUIRED'])
    await t.db.update(memberships).set({ role: 'admin' }).where(eq(memberships.id, wg.id.Ben))
    expect(await overtaken(wg, { leftOn: '2027-01-09' }, () => send(wg))).toEqual([403, 'MOVED_OUT'])
  })

  test('eine Abschreibung löschen: 403', async () => {
    const wg = await withDebtor()
    await promote(wg, 'Ben')
    const { id } = (await wg.settle('write-off', 'Caro', { amount: 4500, split: wg.equal('Anna') }, 'Anna')).json()
    const send = () => wg.call('DELETE', `/entries/${id}?version=1`, undefined, 'Ben')
    expect(await overtaken(wg, { role: 'member' }, send)).toEqual([403, 'ADMIN_REQUIRED'])
    expect(await wg.balances()).toEqual({ Anna: -3000, Ben: 3000 })
  })

  test('auch keine Ausgabe mehr', async () => {
    const wg = await setUp()
    const body = { id: randomUUID(), date: '2027-01-05', description: 'x', amount: 1, payerId: wg.id.Ben, split: wg.equal('Anna') }
    const send = () => wg.call('POST', '/expenses', body, 'Ben')
    expect(await overtaken(wg, { leftOn: '2027-01-09' }, send)).toEqual([403, 'MOVED_OUT'])
  })
})

describe('Schlussabrechnung', () => {
  test('die ausgezogene Person sieht ihre eigene mit Namen, aber nur ihre Buchungen und sonst nichts', async () => {
    const wg = await withDebtor()
    const foreign = await wg.addExpense('Anna', ['Anna', 'Ben'], 800, '2027-02-01')
    const res = await wg.settlement('Caro', 'Caro')
    expect(res.statusCode).toBe(200)
    const { entries: own, members, ...rest } = res.json()
    expect(rest).toEqual({
      status: 'movedOut',
      balance: -4500,
      transfers: [
        { fromId: wg.id.Caro, toId: wg.id.Ben, amount: 2600 },
        { fromId: wg.id.Caro, toId: wg.id.Anna, amount: 1900 },
      ],
      nextCursor: null,
    })
    expect(own.map((e: { amount: number }) => e.amount)).toEqual([1500, 3000])
    expect(res.body).not.toContain(foreign.id)
    expect(members).toHaveLength(3)
    expect(members).toEqual(
      expect.arrayContaining((['Anna', 'Ben', 'Caro'] as const).map((name) => ({ id: wg.id[name], name }))),
    )
    for (const path of ['/entries', '/members', '/balances', '', '/entries?deleted=true']) {
      expect(code(await wg.call('GET', path, undefined, 'Caro'))).toEqual([403, 'MOVED_OUT'])
    }
    expect(code(await wg.settlement('Ben', 'Caro'))).toEqual([403, 'MOVED_OUT'])
  })

  test('nennt nur, wer darin vorkommt; Aktive sehen jede', async () => {
    const wg = await setUp()
    await wg.addExpense('Ben', ['Caro'], 100)
    await wg.addExpense('Ben', ['Anna'], 100)
    const res = await wg.settlement('Caro', 'Ben')
    expect(res.json().members.map((m: { name: string }) => m.name).sort()).toEqual(['Anna', 'Ben', 'Caro'])
    // Anna booked the entry above; without a booking only the person remains.
    expect((await (await setUp()).settlement('Caro', 'Ben')).json()).toEqual({
      status: 'active',
      balance: 0,
      transfers: [],
      entries: [],
      nextCursor: null,
      members: [{ id: expect.any(String), name: 'Caro' }],
    })
  })

  test('eine eigene Zahlung kann sie erfassen, eine fremde und alles andere nicht', async () => {
    const wg = await withDebtor()
    const pay = (payerId: string, toId: string, amount = 3000) =>
      wg.call('POST', '/payments', { id: randomUUID(), amount, payerId, toId }, 'Caro')
    expect((await pay(wg.id.Caro, wg.id.Ben)).statusCode).toBe(201)
    expect((await pay(wg.id.Anna, wg.id.Caro, 100)).statusCode).toBe(201)
    expect(code(await pay(wg.id.Anna, wg.id.Ben))).toEqual([403, 'MOVED_OUT'])
    expect(await wg.balances()).toEqual({ Anna: 1600, Ben: 0, Caro: -1600 })
    const [own] = (await wg.settlement('Caro', 'Caro')).json().entries
    // A mistake can be taken back, but only by whoever recorded it, and nothing can be changed.
    expect(own).toMatchObject({ amount: 100, createdBy: wg.id.Caro })
    const { kind, version, date, description, payerId, toId } = own
    const change = { kind, version, date, description, payerId, toId, amount: 200 }
    expect(code(await wg.call('PUT', `/entries/${own.id}`, change, 'Caro'))).toEqual([403, 'MOVED_OUT'])
    expect((await wg.call('DELETE', `/entries/${own.id}?version=1`, undefined, 'Caro')).statusCode).toBe(204)
    expect(await wg.balances()).toEqual({ Anna: 1500, Ben: 0, Caro: -1500 })
  })

  describe('eine Zahlung löschen nach dem Auszug', () => {
    const pay = (wg: Household, payer: Name, to: Name, as: Name) =>
      wg.ok('POST', '/payments', { id: randomUUID(), amount: 100, payerId: wg.id[payer], toId: wg.id[to] }, as)
    const remove = async (wg: Household, { id }: { id: string }, as: Name) =>
      code(await wg.call('DELETE', `/entries/${id}?version=1`, undefined, as))

    test('geht nur mit einer selbst erfassten, an der die Person beteiligt ist', async () => {
      const wg = await withDebt()
      const foreign = await pay(wg, 'Anna', 'Ben', 'Caro')
      const [expense] = (await wg.settlement('Caro')).json().entries
      await wg.setExit('Caro', EXIT)
      t.setNow(AFTER)
      const byAnna = await pay(wg, 'Caro', 'Anna', 'Anna')
      for (const entry of [expense, byAnna]) expect(await remove(wg, entry, 'Caro')).toEqual([403, 'MOVED_OUT'])
      // As when reading: they do not learn whether it exists.
      for (const entry of [foreign, { id: randomUUID() }]) expect(await remove(wg, entry, 'Caro')).toEqual([404, 'NOT_FOUND'])
    })

    test('geht auch, wenn sie von einer früheren Mitgliedschaft aus erfasst wurde', async () => {
      const wg = await withDebtor()
      const payment = await pay(wg, 'Caro', 'Ben', 'Caro')
      const again = await wg.rejoin('Caro')
      await wg.ok('PUT', `/members/${again}/exit`, { leftOn: '2027-02-05' }, 'Caro')
      t.setNow(new Date('2027-02-06T12:00:00Z'))
      expect(await remove(wg, payment, 'Caro')).toEqual([204, undefined])
    })

    test('geht nicht mehr, sobald eine beteiligte Abrechnung abgeschlossen ist', async () => {
      const wg = await setUp()
      await wg.addExpense('Ben', ['Caro'], 100)
      await wg.setExit('Ben', EXIT)
      await wg.setExit('Caro', EXIT)
      t.setNow(AFTER)
      const payment = await pay(wg, 'Caro', 'Ben', 'Caro')
      expect((await wg.close('Ben')).statusCode).toBe(200)
      expect(await remove(wg, payment, 'Caro')).toEqual([409, 'ENTRY_LOCKED'])
    })
  })

  test('nennt Zeiträume nur, wo derselbe Name mehrmals vorkommt', async () => {
    const wg = await withDebtor()
    const again = await wg.rejoin('Caro')
    await wg.ok('POST', '/payments', { id: randomUUID(), amount: 100, payerId: wg.id.Caro, toId: again })
    const { members } = (await wg.settlement('Caro', 'Caro')).json()
    const [first] = members.filter((m: { id: string }) => m.id === wg.id.Caro)
    const [second] = members.filter((m: { id: string }) => m.id === again)
    expect(first).toEqual({ id: wg.id.Caro, name: 'Caro', stay: { joinedOn: '2027-01-01', leftOn: EXIT, status: 'movedOut' } })
    expect(second).toMatchObject({ name: 'Caro', stay: { leftOn: null, status: 'active' } })
    expect(members.find((m: { id: string }) => m.id === wg.id.Anna)).toEqual({ id: wg.id.Anna, name: 'Anna' })
  })

  test('wer wieder einzieht, erreicht die ältere offene Mitgliedschaft weiterhin', async () => {
    const wg = await withDebtor()
    const again = await wg.rejoin('Caro')
    expect((await wg.settlement('Caro', 'Caro')).json()).toMatchObject({ balance: -4500, status: 'movedOut' })
    const payment = { id: randomUUID(), amount: 3000, payerId: wg.id.Caro, toId: wg.id.Ben }
    expect((await wg.call('POST', '/payments', payment, 'Caro')).statusCode).toBe(201)

    // After moving out a second time, both are still theirs.
    expect((await wg.call('PUT', `/members/${again}/exit`, { leftOn: '2027-02-05' }, 'Caro')).statusCode).toBe(200)
    t.setNow(new Date('2027-02-06T12:00:00Z'))
    expect((await wg.settlement('Caro', 'Caro')).json().balance).toBe(-1500)
    const rest = { id: randomUUID(), amount: 1500, payerId: wg.id.Caro, toId: wg.id.Anna }
    expect((await wg.call('POST', '/payments', rest, 'Caro')).statusCode).toBe(201)
    expect((await wg.close('Caro')).statusCode).toBe(200)
  })
})

describe('Eigene Mitgliedschaften', () => {
  test('isSelf gilt für alle eigenen und verrät nichts über andere, die wieder eingezogen sind', async () => {
    const wg = await withDebtor()
    const again = await wg.rejoin('Caro')
    const self = async (as: Name) =>
      (await wg.ok('GET', '/members', undefined, as)).filter((m: { isSelf: boolean }) => m.isSelf).map((m: { id: string }) => m.id)
    expect((await self('Caro')).sort()).toEqual([wg.id.Caro, again].sort())
    expect(await self('Anna')).toEqual([wg.id.Anna])
    const members = await wg.ok('GET', '/members')
    for (const member of members) {
      expect(Object.keys(member).sort()).toEqual(['exitSetByAdmin', 'id', 'isSelf', 'joinedOn', 'leftOn', 'name', 'role', 'status'])
    }
  })

  test('die Liste der WGs nennt alle eigenen offenen Schlussabrechnungen, auch nach zwei Auszügen', async () => {
    const wg = await withDebtor()
    const open = async (as: Name) => {
      const res = await t.app.inject({ url: '/api/v1/households', headers: wg.members[as].headers })
      return res.json()[0].openSettlements
    }
    expect(await open('Caro')).toEqual([wg.id.Caro])
    const again = await wg.rejoin('Caro')
    expect(await open('Caro')).toEqual([wg.id.Caro])
    expect(await open('Anna')).toEqual([])
    await wg.call('PUT', `/members/${again}/exit`, { leftOn: '2027-02-05' }, 'Caro')
    t.setNow(new Date('2027-02-06T12:00:00Z'))
    expect((await open('Caro')).sort()).toEqual([wg.id.Caro, again].sort())
    await t.db.update(memberships).set({ closedAt: t.now() }).where(eq(memberships.id, wg.id.Caro))
    expect(await open('Caro')).toEqual([again])
  })
})

describe('Abschreibung und Verzicht', () => {
  test('ein Admin verteilt die Schuld auf Anna und Ben', async () => {
    const wg = await withDebtor()
    const body = { amount: 4500, split: wg.equal('Anna', 'Ben') }
    expect(code(await wg.settle('write-off', 'Caro', body, 'Ben'))).toEqual([403, 'ADMIN_REQUIRED'])
    expect(code(await wg.settle('write-off', 'Caro', body, 'Caro'))).toEqual([403, 'MOVED_OUT'])
    expect(code(await wg.settle('write-off', 'Caro', { ...body, amount: 4501 }, 'Anna'))).toEqual([400, 'AMOUNT_TOO_HIGH'])
    const booked = await wg.settle('write-off', 'Caro', body, 'Anna')
    expect(booked.statusCode).toBe(201)
    expect(booked.json()).toMatchObject({
      kind: 'writeOff',
      direction: 'debt',
      date: '2027-02-05',
      amount: 4500,
      payerId: wg.id.Caro,
      createdBy: wg.id.Anna,
    })
    expect(await wg.balances()).toEqual({ Ben: 750, Anna: -750 })
    expect((await wg.settlement('Caro')).json()).toMatchObject({ balance: 0, transfers: [] })
    // Visible to everybody.
    expect((await wg.ok('GET', '/entries', undefined, 'Ben')).entries[0].id).toBe(booked.json().id)
    expect(code(await wg.settle('write-off', 'Caro', { ...body, amount: 1 }, 'Anna'))).toEqual([400, 'AMOUNT_TOO_HIGH'])
  })

  test('wiederholt oder gleichzeitig gesendet zählt sie einmal, auch nach dem Abschluss', async () => {
    const wg = await withDebtor()
    const body = { id: randomUUID(), amount: 4500, split: wg.equal('Anna', 'Ben') }
    const send = (changes: Payload = {}) => wg.settle('write-off', 'Caro', { ...body, ...changes }, 'Anna')
    const all = await Promise.all(Array.from({ length: 4 }, () => send()))
    expect(all.map((res) => res.statusCode).sort()).toEqual([200, 200, 200, 201])
    expect(code(await send({ amount: 4499 }))).toEqual([409, 'ID_IN_USE'])
    expect(await wg.balances()).toEqual({ Ben: 750, Anna: -750 })
    expect((await wg.close('Caro')).statusCode).toBe(200)
    expect((await send()).statusCode).toBe(200)
    expect(code(await send({ id: randomUUID() }))).toEqual([409, 'ENTRY_LOCKED'])
  })

  test('eine Korrektur des Austritts nach einer Abschreibung verändert keinen Saldo', async () => {
    const wg = await withDebtor()
    await wg.settle('write-off', 'Caro', { amount: 4500, split: wg.equal('Anna', 'Ben') }, 'Anna')
    const before = { Ben: 750, Anna: -750 }
    expect(await wg.balances()).toEqual(before)
    expect((await wg.setExit('Caro', '2027-01-20')).json()).toMatchObject({ status: 'movedOut' })
    expect(await wg.balances()).toEqual(before)
    // Back in the household, the person is listed again, still with nothing open.
    expect((await wg.setExit('Caro', '2027-02-28')).json()).toMatchObject({ status: 'active' })
    expect(await wg.balances()).toEqual({ ...before, Caro: 0 })
    expect((await wg.withdraw('Caro')).statusCode).toBe(204)
    expect(await wg.balances()).toEqual({ ...before, Caro: 0 })
  })

  test('die eigene Schuld schreibt niemand ab, auch nicht nach der Rückkehr als Admin', async () => {
    const wg = await withDebtor()
    const again = await wg.rejoin('Caro')
    await wg.ok('PATCH', `/members/${again}`, { role: 'admin' })
    const body = { amount: 4500, split: wg.equal('Anna', 'Ben') }
    expect(code(await wg.settle('write-off', 'Caro', body, 'Caro'))).toEqual([403, 'OWN_DEBT'])
    expect((await wg.settle('write-off', 'Caro', body, 'Anna')).statusCode).toBe(201)
  })

  test('nur nach dem Auszug, und nur auf andere Aktive', async () => {
    const wg = await withDebt()
    const send = async (split: Payload) => code(await wg.settle('write-off', 'Caro', { amount: 100, split }, 'Anna'))
    expect(await send(wg.equal('Anna'))).toEqual([409, 'NOT_MOVED_OUT'])
    await wg.setExit('Caro', EXIT)
    await wg.setExit('Ben', EXIT)
    t.setNow(AFTER)
    const again = await wg.rejoin('Caro')
    for (const split of [wg.equal('Anna', 'Ben'), wg.equal('Caro')]) {
      expect(await send(split)).toEqual([400, 'NOT_ACTIVE_MEMBER'])
    }
    expect(await send({ mode: 'equal', memberIds: [wg.id.Anna, again] })).toEqual([400, 'SAME_PERSON'])
    expect(await send({ mode: 'equal', memberIds: [randomUUID()] })).toEqual([400, 'UNKNOWN_MEMBER'])
    expect(await send(wg.equal('Anna'))).toEqual([201, undefined])
  })

  test('auf ein Guthaben verzichtet nur die ausgezogene Person selbst', async () => {
    const wg = await withCreditor()
    const body = { amount: 4500, split: wg.equal('Anna', 'Ben') }
    expect(code(await wg.settle('waive', 'Caro', body, 'Anna'))).toEqual([403, 'NOT_YOUR_CREDIT'])
    expect(code(await wg.settle('waive', 'Ben', body, 'Caro'))).toEqual([403, 'NOT_YOUR_CREDIT'])
    expect(code(await wg.settle('write-off', 'Caro', body, 'Anna'))).toEqual([400, 'AMOUNT_TOO_HIGH'])
    expect(code(await wg.settle('waive', 'Caro', { ...body, amount: 4501 }, 'Caro'))).toEqual([400, 'AMOUNT_TOO_HIGH'])
    expect(code(await wg.settle('waive', 'Caro', { ...body, split: wg.equal('Caro') }, 'Caro'))).toEqual([400, 'NOT_ACTIVE_MEMBER'])
    const waived = await wg.settle('waive', 'Caro', body, 'Caro')
    expect([waived.statusCode, waived.json()]).toEqual([
      201,
      expect.objectContaining({ kind: 'writeOff', direction: 'credit', payerId: wg.id.Caro, createdBy: wg.id.Caro }),
    ])
    expect(await wg.balances()).toEqual({ Anna: 750, Ben: -750 })
  })

  test('ein wiederholter Verzicht mit derselben ID zählt einmal', async () => {
    const wg = await withCreditor()
    const body = { id: randomUUID(), amount: 4500, split: wg.equal('Anna', 'Ben') }
    const send = (changes: Payload = {}) => wg.settle('waive', 'Caro', { ...body, ...changes }, 'Caro')
    const all = await Promise.all(Array.from({ length: 3 }, () => send()))
    expect(all.map((res) => res.statusCode).sort()).toEqual([200, 200, 201])
    expect(code(await send({ amount: 4499 }))).toEqual([409, 'ID_IN_USE'])
    expect(await wg.balances()).toEqual({ Anna: 750, Ben: -750 })
  })

  test('kein Verzicht vor dem Auszug, und keiner mit Schulden; nach der Rückkehr geht es noch', async () => {
    const wg = await setUp()
    await wg.addExpense('Caro', ['Anna'], 1000)
    const body = { amount: 1000, split: wg.equal('Anna') }
    expect(code(await wg.settle('waive', 'Caro', body, 'Caro'))).toEqual([409, 'NOT_MOVED_OUT'])
    await wg.setExit('Caro', EXIT)
    t.setNow(AFTER)
    await wg.rejoin('Caro')
    expect((await wg.settle('waive', 'Caro', body, 'Caro')).statusCode).toBe(201)

    const debtor = await withDebtor()
    const waive = await debtor.settle('waive', 'Caro', { amount: 1, split: debtor.equal('Anna') }, 'Caro')
    expect(code(waive)).toEqual([400, 'AMOUNT_TOO_HIGH'])
  })
})

describe('Abschliessen', () => {
  test('erst nach dem Auszug und mit Saldo 0, nur durch Admins', async () => {
    const wg = await withDebt()
    expect(code(await wg.close('Caro'))).toEqual([409, 'NOT_MOVED_OUT'])
    await wg.setExit('Caro', EXIT)
    t.setNow(AFTER)
    expect(code(await wg.close('Caro', 'Ben'))).toEqual([403, 'ADMIN_REQUIRED'])
    expect(code(await wg.close('Caro'))).toEqual([409, 'BALANCE_NOT_ZERO'])
    await wg.settle('write-off', 'Caro', { amount: 4500, split: wg.equal('Anna') }, 'Anna')
    const closed = await wg.close('Caro')
    expect([closed.statusCode, closed.json()]).toEqual([200, expect.objectContaining({ id: wg.id.Caro, status: 'closed' })])
    expect(code(await wg.close('Caro'))).toEqual([409, 'MEMBERSHIP_CLOSED'])
    expect((await wg.settlement('Caro')).json()).toMatchObject({ status: 'closed', balance: 0 })
    expect(code(await wg.settlement('Caro', 'Caro'))).toEqual([404, 'NOT_FOUND'])
  })

  test('danach sind alle Buchungen mit der Person gesperrt', async () => {
    const wg = await withDebtor()
    await wg.settle('write-off', 'Caro', { amount: 4500, split: wg.equal('Anna') }, 'Anna')
    await wg.close('Caro')
    const LOCKED = [409, 'ENTRY_LOCKED']
    const content = { date: TODAY, description: 'x', amount: 100, payerId: wg.id.Anna, split: wg.equal('Caro') }
    expect(code(await wg.call('POST', '/expenses', { ...content, id: randomUUID() }))).toEqual(LOCKED)
    const mine = eq(entries.householdId, wg.householdId)
    const rows = await t.db.select().from(entries).where(mine)
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(code(await wg.call('DELETE', `/entries/${row.id}?version=1`))).toEqual(LOCKED)
      if (row.kind !== 'expense') continue
      const put = await wg.call('PUT', `/entries/${row.id}`, { ...content, kind: 'expense', version: 1 })
      expect(code(put)).toEqual(LOCKED)
    }
    expect(await t.db.$count(entries, and(mine, sql`deleted_at is null`))).toBe(3)
  })

  describe('mit wiederkehrenden Ausgaben', () => {
    const addTemplate = (wg: Household, changes: Payload = {}) =>
      wg.ok('POST', '/recurring', {
        id: randomUUID(),
        description: 'Miete',
        amount: 9000,
        payerId: wg.id.Anna,
        split: { mode: 'equal', memberIds: 'all' },
        rhythm: { unit: 'month', interval: 1 },
        startOn: '2027-01-20',
        ...changes,
      })
    const dates = async (wg: Household) =>
      (await wg.ok('GET', '/entries')).entries.map((entry: { date: string }) => entry.date)

    test('fällige Termine werden vorher gebucht und zählen zum Saldo', async () => {
      const wg = await setUp()
      await addTemplate(wg)
      await wg.setExit('Caro', EXIT)
      t.setNow(AFTER)
      // The balance is still 0, but Caro owes a third of the rent that nobody has booked yet.
      expect(await wg.balances()).toEqual({ Anna: 0, Ben: 0 })
      expect(code(await wg.close('Caro'))).toEqual([409, 'BALANCE_NOT_ZERO'])
      const payment = { id: randomUUID(), date: TODAY, amount: 3000, payerId: wg.id.Caro, toId: wg.id.Anna }
      await wg.ok('POST', '/payments', payment)
      expect((await wg.close('Caro')).statusCode).toBe(200)
      expect(await dates(wg)).toEqual(['2027-01-20', TODAY])
      expect(await wg.balances()).toEqual({ Anna: 3000, Ben: -3000 })
    })

    test('ausgelassene Termine einer pausierten Vorlage verhindern den Abschluss', async () => {
      const wg = await setUp()
      const shared = await addTemplate(wg, { payerId: wg.id.Ben, description: 'Internet' })
      const chosen = await addTemplate(wg, { split: wg.equal('Ben', 'Caro') })
      // Does not concern Caro.
      await addTemplate(wg, { payerId: wg.id.Ben, split: wg.equal('Anna', 'Ben'), description: 'Zeitung' })
      await wg.setExit('Ben', '2027-01-15')
      await wg.setExit('Caro', EXIT)
      t.setNow(AFTER)

      const refused = await wg.close('Caro')
      expect([refused.statusCode, refused.json().error]).toEqual([
        409,
        {
          code: 'RECURRING_OPEN',
          message: expect.any(String),
          templates: [
            { id: shared.id, description: 'Internet' },
            { id: chosen.id, description: 'Miete' },
          ],
        },
      ])
      expect((await wg.settlement('Caro')).json().status).toBe('movedOut')

      await wg.ok('DELETE', `/recurring/${chosen.id}`)
      await bookDueExpenses(t)
      await wg.ok('PATCH', `/recurring/${shared.id}`, { payerId: wg.id.Anna })
      await wg.ok('POST', `/recurring/${shared.id}/resume`, { skipMissed: true })
      expect((await wg.close('Caro')).statusCode).toBe(200)
    })

    test('Termine nach dem Auszug verhindern ihn nicht', async () => {
      const wg = await setUp()
      await addTemplate(wg, { payerId: wg.id.Caro, startOn: '2027-02-01' })
      await wg.setExit('Caro', EXIT)
      t.setNow(AFTER)
      expect((await wg.close('Caro')).statusCode).toBe(200)
      expect(await wg.ok('GET', '/recurring')).toMatchObject([{ pausedReason: 'PAYER_LEFT', nextDueOn: '2027-02-01' }])
    })
  })
})
