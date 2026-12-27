import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { emailOutbox, entries, households, users } from '../src/db/schema.js'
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
      send('POST', `${url}/shopping`, { id: randomUUID(), name: text }),
      send('POST', `${url}/shopping`, { id: randomUUID(), name: 'Milch', quantity: text }),
      send('POST', `${url}/tasks`, { id: randomUUID(), title: text }),
      send('POST', `${url}/tasks`, { id: randomUUID(), title: 'Putzen', note: text }),
      t.app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: { email: `${randomUUID()}@example.com`, name: text, password: 'richtig-langes-passwort' },
      }),
    ]
  }
  return { householdId, userId, headers, url, send, expense, all }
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

test('HTML in den Listen ist gewöhnlicher Text: gespeichert wie getippt, nie als Seite ausgeliefert und in keiner E-Mail', async () => {
  const { url, headers, send } = await setUp()
  const html = '<img src=x onerror="alert(1)">'
  const note = `</script>\n${html}`
  const sent = [
    await send('POST', `${url}/shopping`, { id: randomUUID(), name: html, quantity: '<b>2</b>' }),
    await send('POST', `${url}/tasks`, { id: randomUUID(), title: html, note }),
  ]
  expect(sent.map((res) => res.statusCode)).toEqual([201, 201])
  const task = `${url}/tasks/${sent[1]!.json().id}`
  const read = (path: string) => t.app.inject({ url: `/api/v1${path}`, headers })
  const [shopping, single, own] = await Promise.all([`${url}/shopping`, task, '/me/export'].map(read))
  expect(shopping!.json().items).toMatchObject([{ name: html, quantity: '<b>2</b>' }])
  expect(single!.json()).toMatchObject({ title: html, note })
  expect(own!.json().households).toMatchObject([{ shopping: [{ name: html }], tasks: [{ title: html, note }] }])
  expect(own!.headers['content-disposition']).toMatch(/^attachment/)
  for (const res of [shopping!, single!, own!, ...sent]) {
    expect(res.headers).toMatchObject({ 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' })
  }
  const mails = await t.db.select().from(emailOutbox)
  expect(JSON.stringify(mails)).not.toContain('onerror')
})

test('zu lange Texte und zu grosse Anfragen an die Listen lehnt der Server ab', async () => {
  const { url, send } = await setUp()
  const item = (more: object) => send('POST', `${url}/shopping`, { id: randomUUID(), name: 'x', ...more })
  const task = (more: object) => send('POST', `${url}/tasks`, { id: randomUUID(), title: 'x', ...more })
  const x = (length: number) => 'x'.repeat(length)
  const longest = await Promise.all([item({ name: x(100), quantity: x(40) }), task({ title: x(200), note: x(2000) })])
  expect(longest.map((res) => res.statusCode)).toEqual([201, 201])
  const ids = (length: number) => ({ ids: Array.from({ length }, () => randomUUID()) })
  expect((await send('POST', `${url}/shopping/remove`, ids(300))).statusCode).toBe(204)
  const tooLong = [item({ name: x(101) }), item({ quantity: x(41) }), task({ title: x(201) }), task({ note: x(2001) }), send('POST', `${url}/shopping/remove`, ids(301))]
  for (const res of await Promise.all(tooLong)) expect(code(res)).toEqual([400, 'VALIDATION_ERROR'])
  for (const res of [await item({ name: x(1024 * 1024) }), await task({ note: x(1024 * 1024) })]) {
    expect(code(res)).toEqual([413, 'PAYLOAD_TOO_LARGE'])
  }
})
