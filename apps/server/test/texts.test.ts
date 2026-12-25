import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { entries, households, users } from '../src/db/schema.js'
import { createHousehold, createTestApp } from './helpers.js'

// Names and descriptions that say something else than they show, or show nothing.

let t: Awaited<ReturnType<typeof createTestApp>>
beforeAll(async () => {
  t = await createTestApp({ now: new Date('2027-01-10T12:00:00Z') })
})
afterAll(async () => {
  await t?.close()
})

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
  const { headers, membershipId, userId } = members.Anna
  const send = (method: 'POST' | 'PUT' | 'PATCH', path: string, payload: object) =>
    t.app.inject({ method, url: `/api/v1${path}`, headers, payload })
  const url = `/households/${householdId}`
  const expense = (description: string) => ({
    id: randomUUID(),
    date: '2027-01-10',
    description,
    amount: 100,
    payerId: membershipId,
    split: { mode: 'equal', memberIds: [membershipId] },
  })
  const rhythm = { unit: 'month', interval: 1 }
  /** Everywhere somebody can enter a text. */
  const all = (text: string) => {
    const { date: startOn, ...template } = expense(text)
    const payment = { id: randomUUID(), description: text, amount: 1, payerId: membershipId, toId: members.Ben.membershipId }
    return [
      send('PATCH', '/me', { name: text }),
      send('PATCH', url, { name: text }),
      send('POST', '/households', { name: text }),
      send('POST', `${url}/expenses`, expense(text)),
      send('POST', `${url}/payments`, payment),
      send('POST', `${url}/recurring`, { ...template, startOn, rhythm }),
      t.app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: { email: `${randomUUID()}@example.com`, name: text, password: 'richtig-langes-passwort' },
      }),
    ]
  }
  return { householdId, userId, url, send, expense, all }
}
const code = (res: { statusCode: number; body: string }) => [res.statusCode, JSON.parse(res.body).error?.code]

test.each([
  ['Richtungswechsel', 'Anna\u202Egpj'],
  ['Isolierung der Richtung', 'Anna\u2066x\u2069'],
  ['Richtungsmarke', 'Anna\u200Fx'],
  ['Zeilentrenner', 'Anna\u2028Ben'],
  ['Absatztrenner', 'Anna\u2029Ben'],
  ['nur Leerzeichen ohne Breite', '\u200B\u200B'],
  ['nur Verbinder', '\u200D'],
  ['nur ein koreanisches Füllzeichen', '\u3164'],
  ['nur eine leere Brailleschrift', '\u2800'],
  ['nur ein Zeichen zum Kombinieren', '\u0301'],
])('abgelehnt: %s', async (_, text) => {
  const { all } = await setUp()
  for (const res of await Promise.all(all(text))) expect(code(res)).toEqual([400, 'UNREADABLE_TEXT'])
})

test.each(['Zoë', '👩‍👩‍👧', '❤️', '🏴󠁧󠁢󠁥󠁮󠁧󠁿 Tee', '李', 'נועה', 'می‌خواهم', '7', '?', 'e\u0301'])('erlaubt: %s', async (text) => {
  const { all } = await setUp()
  for (const res of await Promise.all(all(text))) expect([res.statusCode, res.body]).toEqual([expect.toSatisfy((s) => s < 300), res.body])
})

test('andere Fehler einer Eingabe behalten ihren Code', async () => {
  const { send } = await setUp()
  expect(code(await send('PATCH', '/me', { name: '' }))).toEqual([400, 'VALIDATION_ERROR'])
  expect(code(await send('PATCH', '/me', { name: 'x'.repeat(61) }))).toEqual([400, 'VALIDATION_ERROR'])
})

test('was schon gespeichert ist, bleibt lesbar und änderbar', async () => {
  const { householdId, userId, url, send, expense } = await setUp()
  const old = 'Alt\u202Etxet'
  const { id, ...content } = expense('Tee')
  expect((await send('POST', `${url}/expenses`, { id, ...content })).statusCode).toBe(201)
  await t.db.update(entries).set({ description: old }).where(eq(entries.id, id))
  await t.db.update(households).set({ name: old }).where(eq(households.id, householdId))
  await t.db.update(users).set({ name: old }).where(eq(users.id, userId))

  const change = { ...content, kind: 'expense', version: 1 }
  // The app always sends the whole entry.
  const changed = await send('PUT', `${url}/entries/${id}`, { ...change, description: old, amount: 200 })
  expect([changed.statusCode, changed.json().description, changed.json().amount]).toEqual([200, old, 200])
  const other = await send('PUT', `${url}/entries/${id}`, { ...change, version: 2, description: `${old}!` })
  expect(code(other)).toEqual([400, 'UNREADABLE_TEXT'])
  const corrected = await send('PUT', `${url}/entries/${id}`, { ...change, version: 2, description: 'Alt' })
  expect(corrected.json().description).toBe('Alt')

  const household = await send('PATCH', url, { currency: 'CHF' })
  expect([household.statusCode, household.json().name]).toEqual([200, old])
  expect((await send('PATCH', '/me', { name: 'Anna' })).json().name).toBe('Anna')
})
