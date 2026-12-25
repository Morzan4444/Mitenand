import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { entries, households, invites, memberships } from '../src/db/schema.js'
import { deleteUnusedHouseholds } from '../src/households/unused.js'
import { createHousehold, createTestApp, createUser, TEST_PASSWORD, whileLocked } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(START))

type Headers = Record<string, string>
const later = (days: number) => t.setNow(new Date(START.getTime() + days * DAY))
const send = (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, headers: Headers, payload?: object) =>
  t.app.inject({ method, url: `/api/v1${path}`, headers, ...(payload && { payload }) })
const exists = async (id: string) => (await t.db.$count(households, eq(households.id, id))) === 1

async function setUp<const Name extends string>(names: Name[]) {
  const { householdId, members } = await createHousehold(t.app, names)
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, householdId))
  const base = `/households/${householdId}`
  return {
    householdId,
    members,
    base,
    leave: (name: Name, leftOn: string) =>
      send('PUT', `${base}/members/${members[name].membershipId}/exit`, members[name].headers, { leftOn }),
    exists: () => exists(householdId),
  }
}

test('ein Konto kann die Plätze des Servers nicht aufbrauchen, auch nicht mit sofortigem Auszug', async () => {
  const own = await createTestApp({ now: START, env: { LIMIT_HOUSEHOLDS_TOTAL: 12 } })
  onTestFinished(() => own.close())
  const { headers } = await createUser(own.app, 'Mallory')
  const call = (method: 'POST' | 'PATCH' | 'PUT', path: string, payload: object) =>
    own.app.inject({ method, url: `/api/v1/households${path}`, headers, payload })
  const results = []
  for (let i = 0; i < 12; i++) {
    const created = await call('POST', '', { name: `WG ${i}` })
    results.push(created.statusCode)
    if (created.statusCode !== 201) continue
    const { id, me } = created.json()
    await call('PATCH', `/${id}/members/${me.id}`, { joinedOn: '2027-01-07' })
    const left = await call('PUT', `/${id}/members/${me.id}/exit`, { leftOn: '2027-01-07' })
    expect([left.statusCode, left.json().status]).toEqual([200, 'movedOut'])
  }
  expect(results).toEqual([...Array(5).fill(201), ...Array(7).fill(429)])
  expect(await own.db.$count(households)).toBe(0)

  own.setNow(new Date(START.getTime() + DAY))
  expect((await call('POST', '', { name: 'Morgen' })).statusCode).toBe(201)
  own.config.LIMIT_HOUSEHOLD_CREATIONS_PER_DAY = 0
  own.config.LIMIT_HOUSEHOLDS_PER_USER = 0
  for (let i = 0; i < 6; i++) expect((await call('POST', '', { name: 'Ohne Grenze' })).statusCode).toBe(201)
})

test('eine abgelehnte WG zählt nicht zur Tagesgrenze', async () => {
  const { headers } = await createUser(t.app, 'Anna')
  t.config.LIMIT_HOUSEHOLDS_PER_USER = 1
  onTestFinished(() => void (t.config.LIMIT_HOUSEHOLDS_PER_USER = 5))
  for (const status of [201, 409, 409, 409, 409, 409]) {
    expect((await send('POST', '/households', headers, { name: 'WG' })).statusCode).toBe(status)
  }
  t.config.LIMIT_HOUSEHOLDS_PER_USER = 5
  expect((await send('POST', '/households', headers, { name: 'WG' })).statusCode).toBe(201)
})

test('erst wenn die letzte Person ausgezogen ist, verschwindet eine unbenutzte WG', async () => {
  const wg = await setUp(['Anna', 'Ben'])
  await send('POST', `${wg.base}/invites`, wg.members.Anna.headers)
  expect((await wg.leave('Ben', '2027-01-09')).statusCode).toBe(200)
  expect(await wg.exists()).toBe(true)
  // The last day is still to come.
  expect((await wg.leave('Anna', '2027-01-12')).statusCode).toBe(200)
  for (const day of [0, 2]) {
    later(day)
    await deleteUnusedHouseholds(t)
    expect(await wg.exists()).toBe(true)
  }
  later(3)
  await deleteUnusedHouseholds(t)
  expect(await wg.exists()).toBe(false)
  expect(await t.db.$count(invites, eq(invites.householdId, wg.householdId))).toBe(0)
})

test('auch nach dem Löschen des Kontos', async () => {
  const wg = await setUp(['Anna'])
  expect((await send('DELETE', '/me', wg.members.Anna.headers, { password: TEST_PASSWORD })).statusCode).toBe(204)
  await deleteUnusedHouseholds(t)
  expect(await wg.exists()).toBe(true)
  later(1)
  await deleteUnusedHouseholds(t)
  expect(await wg.exists()).toBe(false)
})

test.each(['Buchung', 'gelöschte Buchung', 'Vorlage', 'Einkaufsliste', 'Aufgabe'])('eine WG mit %s bleibt', async (what) => {
  const wg = await setUp(['Anna'])
  const { headers, membershipId } = wg.members.Anna
  const id = randomUUID()
  const content = { id, description: 'x', amount: 1, payerId: membershipId }
  if (what === 'Vorlage') {
    const rhythm = { unit: 'month', interval: 1 }
    const template = { ...content, split: { mode: 'equal', memberIds: 'all' }, rhythm, startOn: '2027-02-01' }
    expect((await send('POST', `${wg.base}/recurring`, headers, template)).statusCode).toBe(201)
    expect(await t.db.$count(entries, eq(entries.householdId, wg.householdId))).toBe(0)
  } else if (what === 'Einkaufsliste') {
    expect((await send('POST', `${wg.base}/shopping`, headers, { id, name: 'Milch' })).statusCode).toBe(201)
  } else if (what === 'Aufgabe') {
    expect((await send('POST', `${wg.base}/tasks`, headers, { id, title: 'Putzen' })).statusCode).toBe(201)
  } else {
    const expense = { ...content, date: '2027-01-02', split: { mode: 'equal', memberIds: [membershipId] } }
    expect((await send('POST', `${wg.base}/expenses`, headers, expense)).statusCode).toBe(201)
  }
  if (what === 'gelöschte Buchung') await send('DELETE', `${wg.base}/entries/${id}?version=1`, headers)
  expect((await wg.leave('Anna', '2027-01-09')).statusCode).toBe(200)
  await deleteUnusedHouseholds(t)
  expect(await wg.exists()).toBe(true)
})

test('zieht im letzten Moment jemand ein, bleibt die WG', async () => {
  const wg = await setUp(['Anna'])
  const { user } = await createUser(t.app, 'Ben')
  await t.db.update(memberships).set({ leftOn: '2027-01-09' }).where(eq(memberships.householdId, wg.householdId))
  await whileLocked(t.db, wg.householdId, [() => deleteUnusedHouseholds(t)], (tx) =>
    tx.insert(memberships).values({ householdId: wg.householdId, userId: user.id, role: 'admin', joinedOn: '2027-01-10' }),
  )
  expect(await wg.exists()).toBe(true)
})
