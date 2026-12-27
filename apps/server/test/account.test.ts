import { randomUUID } from 'node:crypto'
import { eq, inArray, sql } from 'drizzle-orm'
import { deleteExpired } from '../src/auth/service.js'
import { createToken, hashToken } from '../src/auth/tokens.js'
import { emailOutbox, emailTokens, memberships, receipts, sessions, throttles, users } from '../src/db/schema.js'
import { createHousehold, createTestApp, createUser, TEST_PASSWORD, whileLocked } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const TODAY = '2027-01-10'
const DAY = 24 * 60 * 60 * 1000

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(START))

type Name = 'Anna' | 'Ben' | 'Caro'
type Headers = Record<string, string>

const remove = (headers: Headers, password = TEST_PASSWORD) =>
  t.app.inject({ method: 'DELETE', url: '/api/v1/me', headers, payload: { password } })
const code = (res: { statusCode: number; body: string }) => [
  res.statusCode,
  res.body ? JSON.parse(res.body).error?.code : undefined,
]
const rowOf = async (userId: string) => (await t.db.select().from(users).where(eq(users.id, userId)))[0]

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, householdId))
  const id = (name: Name) => members[name].membershipId
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object, as: Name = 'Anna') =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  return {
    householdId,
    members,
    id,
    call,
    async addExpense(payer: Name, among: Name[], amount: number, date = TODAY) {
      const split = { mode: 'equal', memberIds: among.map(id) }
      const payload = { id: randomUUID(), date, description: `von ${payer}`, amount, payerId: id(payer), split }
      expect((await call('POST', '/expenses', payload)).statusCode).toBe(201)
      return payload.id
    },
    async addTemplate(description: string, among: Name[], as: Name) {
      const payload = {
        id: randomUUID(),
        description,
        amount: 100,
        payerId: id('Anna'),
        split: { mode: 'equal', memberIds: among.map(id) },
        rhythm: { unit: 'month', interval: 1 },
        startOn: '2027-01-31',
      }
      expect((await call('POST', '/recurring', payload, as)).statusCode).toBe(201)
    },
    async balances() {
      const { balances } = (await call('GET', '/balances')).json()
      return Object.fromEntries(balances.map((b: { memberId: string; balance: number }) => [b.memberId, b.balance]))
    },
    membership: async (name: Name) => (await t.db.select().from(memberships).where(eq(memberships.id, id(name))))[0],
  }
}

describe('Konto löschen', () => {
  test('Zugang, Adresse und Name verschwinden, Mitgliedschaft endet heute, Salden bleiben', async () => {
    const wg = await setUp()
    await wg.addExpense('Ben', ['Anna', 'Ben', 'Caro'], 9000)
    const before = await wg.balances()
    const { userId, headers } = wg.members.Ben
    const email = (await rowOf(userId))!.email!
    await t.app.inject({ method: 'POST', url: '/api/v1/auth/forgot', payload: { email } })
    await t.db.insert(emailOutbox).values({ to: email, subject: 'alt', priority: 'notice', sentAt: START })

    const res = await remove(headers)
    expect(res.statusCode).toBe(204)
    expect(res.cookies).toMatchObject([{ name: 'wg_session', value: '' }])
    expect(await rowOf(userId)).toMatchObject({
      email: null,
      passwordHash: null,
      emailVerifiedAt: null,
      name: 'Ehemaliges Mitglied',
      deletedAt: START,
    })
    expect(await t.db.$count(sessions, eq(sessions.userId, userId))).toBe(0)
    expect(await t.db.$count(emailTokens, eq(emailTokens.userId, userId))).toBe(0)
    expect((await t.app.inject({ url: '/api/v1/me', headers })).statusCode).toBe(401)
    const traces = [await t.db.select().from(emailOutbox), await t.db.select().from(throttles)]
    expect(JSON.stringify(traces)).not.toContain(email)
    // A mail that went out still counts for the daily limit.
    expect(await t.db.$count(emailOutbox, eq(emailOutbox.subject, 'alt'))).toBe(1)

    expect(await wg.membership('Ben')).toMatchObject({ leftOn: TODAY, closedAt: null })
    expect(await wg.balances()).toEqual(before)
    t.setNow(new Date(START.getTime() + DAY))
    expect((await wg.call('GET', '/balances')).json().balances).toContainEqual({
      memberId: wg.id('Ben'),
      name: 'Ehemaliges Mitglied',
      status: 'movedOut',
      balance: 6000,
    })
  })

  test('dieselbe Adresse kann sich danach neu registrieren', async () => {
    const { user, headers } = await createUser(t.app, 'Anna')
    expect((await remove(headers)).statusCode).toBe(204)
    const login = { email: user.email, password: TEST_PASSWORD }
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: login })).statusCode).toBe(401)
    const payload = { ...login, name: 'Neu' }
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload })).statusCode).toBe(202)
    const [created] = await t.db.select().from(users).where(eq(users.email, user.email))
    expect(created?.name).toBe('Neu')
    expect(created?.id).not.toBe(user.id)
  })

  test('falsches Passwort: 400, und nach zehn Versuchen gesperrt', async () => {
    const { user, headers } = await createUser(t.app, 'Anna')
    const wrong = await Promise.all(Array.from({ length: 10 }, () => remove(headers, 'falsches passwort')))
    expect(wrong.map(code)).toEqual(Array(10).fill([400, 'WRONG_PASSWORD']))
    expect(code(await remove(headers))).toEqual([429, 'TOO_MANY_REQUESTS'])
    expect((await rowOf(user.id))?.email).toBe(user.email)
    t.setNow(new Date(START.getTime() + 15 * 60_000))
    expect((await remove(headers)).statusCode).toBe(204)
  })

  test('ohne Anmeldung 401, mit Cookie nur von der eigenen Seite', async () => {
    expect((await remove({})).statusCode).toBe(401)
    const { headers } = await createUser(t.app, 'Anna')
    const cookie = `wg_session=${headers.authorization.replace('Bearer ', '')}`
    expect(code(await remove({ cookie, origin: 'https://evil.example' }))).toEqual([403, 'FOREIGN_ORIGIN'])
    expect((await remove({ cookie, origin: 'http://localhost:3000' })).statusCode).toBe(204)
  })

  test('als letzter Admin mit weiteren Mitgliedern: 409 mit der WG, und nichts ändert sich', async () => {
    const wg = await setUp()
    const { headers, userId } = wg.members.Anna
    const alone = { method: 'POST', url: '/api/v1/households', headers, payload: { name: 'Allein' } } as const
    expect((await t.app.inject(alone)).statusCode).toBe(201)
    const refused = await remove(headers)
    expect(code(refused)).toEqual([409, 'LAST_ADMIN'])
    expect(refused.json().error.household).toEqual({ id: wg.householdId, name: 'WG Test' })
    const lastDays = async () =>
      (await t.db.select().from(memberships).where(eq(memberships.userId, userId))).map((m) => m.leftOn)
    expect(await lastDays()).toEqual([null, null])
    expect((await t.app.inject({ url: '/api/v1/me', headers })).statusCode).toBe(200)

    await wg.call('PATCH', `/members/${wg.id('Ben')}`, { role: 'admin' })
    expect((await remove(headers)).statusCode).toBe(204)
    expect(await lastDays()).toEqual([TODAY, TODAY])
  })

  test('mit einer Ausgabe nach heute: 409 mit WG und Buchungen', async () => {
    const wg = await setUp()
    const id = await wg.addExpense('Anna', ['Ben'], 100, '2027-01-20')
    const refused = await remove(wg.members.Ben.headers)
    expect(code(refused)).toEqual([409, 'EXPENSES_AFTER_EXIT'])
    expect(refused.json().error).toMatchObject({ household: { id: wg.householdId }, entries: [{ id }] })
    expect((await rowOf(wg.members.Ben.userId))?.name).toBe('Ben')
  })

  test('ein früherer Auszug bleibt, ein späterer wird auf heute vorgezogen', async () => {
    const wg = await setUp()
    await wg.call('PUT', `/members/${wg.id('Ben')}/exit`, { leftOn: '2027-01-05' })
    await wg.call('PUT', `/members/${wg.id('Caro')}/exit`, { leftOn: '2027-01-31' })
    expect((await remove(wg.members.Ben.headers)).statusCode).toBe(204)
    expect((await remove(wg.members.Caro.headers)).statusCode).toBe(204)
    expect((await wg.membership('Ben'))?.leftOn).toBe('2027-01-05')
    expect((await wg.membership('Caro'))?.leftOn).toBe(TODAY)
  })

  test('niemand holt ein gelöschtes Konto zurück; ein früheres Datum geht', async () => {
    const wg = await setUp()
    await remove(wg.members.Ben.headers)
    const exit = `/members/${wg.id('Ben')}/exit`
    expect(code(await wg.call('DELETE', exit))).toEqual([409, 'ACCOUNT_DELETED'])
    expect(code(await wg.call('PUT', exit, { leftOn: '2027-01-31' }))).toEqual([409, 'ACCOUNT_DELETED'])
    expect((await wg.call('PUT', exit, { leftOn: '2027-01-09' })).statusCode).toBe(200)
  })

  test('wer währenddessen zur letzten Admin-Person wird, kann nicht mehr löschen', async () => {
    const wg = await setUp()
    await wg.call('PATCH', `/members/${wg.id('Ben')}`, { role: 'admin' })
    const [res] = await whileLocked(t.db, wg.householdId, [() => remove(wg.members.Anna.headers)], (tx) =>
      tx.update(memberships).set({ role: 'member' }).where(eq(memberships.id, wg.id('Ben'))),
    )
    expect(code(res!)).toEqual([409, 'LAST_ADMIN'])
  })

  test('zwei Personen aus denselben zwei WGs löschen ihr Konto gleichzeitig', async () => {
    const [first, second] = [await setUp(), await setUp()]
    const { Anna, Ben } = first.members
    // The same people in the second household, there invited the other way round.
    const ids = { Anna: second.id('Ben'), Ben: second.id('Anna') }
    for (const name of ['Anna', 'Ben'] as const) {
      const { userId } = first.members[name]
      await t.db.update(memberships).set({ userId }).where(eq(memberships.id, ids[name]))
    }
    const wgs = [first.householdId, second.householdId]
    await t.db.update(memberships).set({ role: 'admin' }).where(inArray(memberships.householdId, wgs))
    const results = await whileLocked(t.db, wgs.toSorted()[0]!, [() => remove(Anna.headers), () => remove(Ben.headers)])
    expect(results.map((res) => res.statusCode)).toEqual([204, 204])
    const rows = await t.db.select().from(memberships).where(inArray(memberships.userId, [Anna.userId, Ben.userId]))
    expect(rows.map((row) => row.leftOn)).toEqual([TODAY, TODAY, TODAY, TODAY])
    expect([(await rowOf(Anna.userId))?.email, (await rowOf(Ben.userId))?.email]).toEqual([null, null])
  })

  test('sind die beiden die letzten Admins, gelingt es nur einer Person, der anderen gar nicht', async () => {
    const [first, second] = [await setUp(), await setUp()]
    const { Anna, Ben } = first.members
    for (const [name, id] of [['Anna', second.id('Ben')], ['Ben', second.id('Anna')]] as const) {
      const { userId } = first.members[name]
      await t.db.update(memberships).set({ userId, role: 'admin' }).where(eq(memberships.id, id))
    }
    await first.call('PATCH', `/members/${first.id('Ben')}`, { role: 'admin' })
    const lowest = [first.householdId, second.householdId].sort()[0]!
    const results = await whileLocked(t.db, lowest, [() => remove(Anna.headers), () => remove(Ben.headers)])
    expect(results.map(code)).toEqual([[204, undefined], [409, 'LAST_ADMIN']])
    const bens = await t.db.select().from(memberships).where(eq(memberships.userId, Ben.userId))
    expect(bens.map((row) => row.leftOn)).toEqual([null, null])
  })

  test('eine Anfrage, die währenddessen läuft, erstellt keine WG mehr', async () => {
    const { user, headers } = await createUser(t.app, 'Anna')
    const pending = await t.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ email: null, passwordHash: null, emailVerifiedAt: null, deletedAt: START })
        .where(eq(users.id, user.id))
      const request = t.app.inject({ method: 'POST', url: '/api/v1/households', headers, payload: { name: 'WG' } })
      void request.then(() => {})
      await new Promise((resolve) => setTimeout(resolve, 200))
      return { request }
    })
    expect((await pending.request).statusCode).toBe(401)
    expect(await t.db.$count(memberships, eq(memberships.userId, user.id))).toBe(0)
  })

  test('ein Link zum Zurücksetzen, der währenddessen benutzt wird, ist ungültig', async () => {
    const { user } = await createUser(t.app, 'Anna')
    const token = createToken()
    const expiresAt = new Date(START.getTime() + DAY)
    await t.db.insert(emailTokens).values({ tokenHash: hashToken(token), userId: user.id, purpose: 'reset', expiresAt })
    const pending = await t.db.transaction(async (tx) => {
      await tx.delete(emailTokens).where(eq(emailTokens.userId, user.id))
      await tx
        .update(users)
        .set({ email: null, passwordHash: null, emailVerifiedAt: null, deletedAt: START })
        .where(eq(users.id, user.id))
      const payload = { token, password: 'ein neues passwort' }
      const request = t.app.inject({ method: 'POST', url: '/api/v1/auth/reset', payload })
      void request.then(() => {})
      // Hashing the new password comes first and takes a moment.
      await vi.waitFor(async () => {
        const waiting = sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
        expect((await t.db.execute(waiting)).rows).toHaveLength(1)
      }, 10_000)
      return { request }
    })
    expect(code(await pending.request)).toEqual([400, 'INVALID_TOKEN'])
    expect((await rowOf(user.id))?.passwordHash).toBeNull()
  })

  test('die leere Hülle verschwindet, sobald keine Mitgliedschaft mehr auf sie zeigt', async () => {
    const wg = await setUp()
    const { user, headers } = await createUser(t.app, 'Dora')
    await remove(headers)
    await remove(wg.members.Ben.headers)
    await deleteExpired(t)
    expect(await rowOf(user.id)).toBeUndefined()
    expect((await rowOf(wg.members.Ben.userId))?.name).toBe('Ehemaliges Mitglied')
  })
})

describe('Export', () => {
  const exportOf = (headers: Headers) => t.app.inject({ url: '/api/v1/me/export', headers })

  test('eigenes Profil und Buchungen mit eigener Beteiligung, andere nur mit Namen', async () => {
    const wg = await setUp()
    const shared = await wg.addExpense('Anna', ['Ben', 'Caro'], 1000)
    const foreign = await wg.addExpense('Anna', ['Caro'], 500)
    const deleted = await wg.addExpense('Anna', ['Ben'], 700)
    await wg.call('DELETE', `/entries/${deleted}?version=1`)
    const paid = { id: randomUUID(), date: TODAY, amount: 300, payerId: wg.id('Ben'), toId: wg.id('Anna') }
    expect((await wg.call('POST', '/payments', paid, 'Caro')).statusCode).toBe(201)
    await wg.addTemplate('Bens Vorlage', ['Anna', 'Ben'], 'Ben')
    await wg.addTemplate('Annas Vorlage', ['Anna', 'Ben'], 'Anna')
    const photo = { householdId: wg.householdId, entryId: shared, bytes: 10, createdAt: START }
    const [mine, other] = [randomUUID(), randomUUID()]
    await t.db.insert(receipts).values([
      { ...photo, id: mine, fileId: randomUUID(), createdBy: wg.id('Ben') },
      { ...photo, id: other, fileId: randomUUID(), createdBy: wg.id('Anna') },
    ])

    const [milk, gone] = [randomUUID(), randomUUID()]
    await wg.call('POST', '/shopping', { id: milk, name: 'Milch', quantity: '2 l' }, 'Ben')
    await wg.call('POST', '/shopping', { id: gone, name: 'Entferntes' }, 'Ben')
    await wg.call('POST', '/shopping/remove', { ids: [gone] }, 'Ben')
    await wg.call('POST', '/shopping', { id: randomUUID(), name: 'Annas Brot' }, 'Anna')

    const assigned = { id: randomUUID(), title: 'Bad putzen', note: 'mit\nEssig', assigneeId: wg.id('Ben'), dueOn: '2027-01-12' }
    await wg.call('POST', '/tasks', assigned, 'Anna')
    await wg.call('POST', '/tasks', { id: randomUUID(), title: 'Velo flicken', assigneeId: wg.id('Anna') }, 'Ben')
    await wg.call('POST', '/tasks', { id: randomUUID(), title: 'Annas Aufgabe', assigneeId: wg.id('Caro') }, 'Anna')

    const res = await exportOf(wg.members.Ben.headers)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch('application/json')
    expect(res.headers['content-disposition']).toBe('attachment; filename="mitenand-export-2027-01-10.json"')
    expect(res.headers['cache-control']).toBe('no-store')

    const [annas, bens] = [await rowOf(wg.members.Anna.userId), await rowOf(wg.members.Ben.userId)]
    const data = res.json()
    expect(data.profile).toEqual({ id: bens!.id, email: bens!.email, name: 'Ben', createdAt: expect.any(String) })
    expect(data.households).toHaveLength(1)
    const [household] = data.households
    expect(household).toMatchObject({
      id: wg.householdId,
      name: 'WG Test',
      currency: 'CHF',
      memberships: [{ id: wg.id('Ben'), role: 'member', joinedOn: '2027-01-01', leftOn: null, status: 'active' }],
    })
    const anna = { name: 'Anna', me: false }
    const ben = { name: 'Ben', me: true }
    const caro = { name: 'Caro', me: false }
    expect(household.entries).toMatchObject([
      { id: paid.id, kind: 'payment', amount: 300, payer: ben, to: anna, shares: [], createdBy: caro },
      {
        id: shared,
        kind: 'expense',
        amount: 1000,
        payer: anna,
        to: null,
        shares: expect.arrayContaining([{ ...ben, amount: 500 }, { ...caro, amount: 500 }]),
      },
    ])
    expect(household.recurring).toMatchObject([
      { description: 'Bens Vorlage', payer: anna, split: { mode: 'equal', members: expect.arrayContaining([anna, ben]) } },
    ])
    expect(household.receipts).toEqual([{ id: mine, entryId: shared, bytes: 10, createdAt: START.toISOString() }])
    expect(household.shopping).toEqual([{ name: 'Milch', quantity: '2 l', createdAt: START.toISOString() }])
    const task = { note: '', dueOn: null, createdAt: START.toISOString(), doneAt: null }
    expect(household.tasks).toHaveLength(2)
    expect(household.tasks).toEqual(
      expect.arrayContaining([
        { ...task, title: 'Bad putzen', note: 'mit\nEssig', assignee: ben, dueOn: '2027-01-12', createdBy: anna },
        { ...task, title: 'Velo flicken', assignee: anna, createdBy: ben },
      ]),
    )
    for (const secret of [annas!.email!, annas!.id, wg.id('Anna'), foreign, deleted, other, 'Entferntes', 'Annas Brot', 'Annas Aufgabe', '$argon2']) {
      expect(res.body).not.toContain(secret)
    }
  })

  test('nach dem Abschluss bleiben die eigenen Buchungen, aber weder Vorlagen noch Listen', async () => {
    const wg = await setUp()
    const id = await wg.addExpense('Anna', ['Ben'], 100, '2027-01-02')
    await wg.addTemplate('Miete', ['Anna', 'Ben'], 'Ben')
    await wg.call('POST', '/shopping', { id: randomUUID(), name: 'Milch' }, 'Ben')
    await wg.call('POST', '/tasks', { id: randomUUID(), title: 'Putzen' }, 'Ben')
    await t.db.update(memberships).set({ leftOn: '2027-01-05', closedAt: START }).where(eq(memberships.id, wg.id('Ben')))
    const [household] = (await exportOf(wg.members.Ben.headers)).json().households
    expect(household.memberships).toMatchObject([{ leftOn: '2027-01-05', status: 'closed' }])
    expect(household.entries).toMatchObject([{ id }])
    expect(household.recurring).toEqual([])
    expect(household.shopping).toEqual([])
    expect(household.tasks).toEqual([])
  })

  test('höchstens zehnmal pro Stunde und Konto', async () => {
    const [anna, ben] = [await createUser(t.app, 'Anna'), await createUser(t.app, 'Ben')]
    // One at a time. Those that are refused do not count.
    const together = await Promise.all(Array.from({ length: 3 }, () => exportOf(anna.headers)))
    expect(together.map((res) => res.statusCode).sort()).toEqual([200, 429, 429])
    for (let i = 0; i < 9; i++) expect((await exportOf(anna.headers)).statusCode).toBe(200)
    expect((await exportOf(anna.headers)).statusCode).toBe(429)
    expect((await exportOf(ben.headers)).statusCode).toBe(200)
    t.setNow(new Date(START.getTime() + 60 * 60_000))
    expect((await exportOf(anna.headers)).statusCode).toBe(200)
  })

  test('ohne WG und ohne Anmeldung', async () => {
    const { headers } = await createUser(t.app, 'Anna')
    expect((await exportOf(headers)).json().households).toEqual([])
    expect((await exportOf({})).statusCode).toBe(401)
  })
})
