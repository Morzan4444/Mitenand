import { randomUUID } from 'node:crypto'
import { createHousehold, createTestApp } from './helpers.js'

// The web app says with every write who it shows. After somebody else has signed in in another
// window, the cookie names that person instead.

let t: Awaited<ReturnType<typeof createTestApp>>
beforeAll(async () => {
  t = await createTestApp({ now: new Date('2027-01-10T12:00:00Z') })
})
afterAll(async () => {
  await t?.close()
})

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
  const { Anna, Ben } = members
  /** Sent by the window of Anna while the cookie belongs to Ben. */
  const send = (method: 'POST' | 'PATCH' | 'DELETE', path: string, payload: object | undefined, shown?: string) =>
    t.app.inject({
      method,
      url: `/api/v1${path}`,
      headers: {
        cookie: `wg_session=${Ben.headers.authorization.replace('Bearer ', '')}`,
        origin: t.config.PUBLIC_URL,
        ...(shown !== undefined && { 'x-acting-user': shown }),
      },
      ...(payload && { payload }),
    })
  const payment = { id: randomUUID(), amount: 100, payerId: Ben.membershipId, toId: Anna.membershipId }
  return { householdId, Anna, Ben, send, payment }
}
const code = (res: { statusCode: number; body: string }) => [res.statusCode, JSON.parse(res.body).error?.code]

test('eine Änderung aus dem Fenster einer anderen Person wird abgelehnt', async () => {
  const { householdId, Anna, send, payment } = await setUp()
  const url = `/households/${householdId}`
  const { code: invite } = (
    await t.app.inject({ method: 'POST', url: `/api/v1${url}/invites`, headers: Anna.headers })
  ).json()
  const writes = [
    ['POST', `${url}/payments`, payment],
    ['PATCH', '/me', { name: 'Annina' }],
    ['DELETE', '/me', { password: 'richtig-langes-passwort' }],
    ['POST', '/households', { name: 'Neu' }],
    ['POST', `/invites/${invite}/accept`, undefined],
    // Without a look at the content.
    ['POST', `${url}/payments`, {}],
  ] as const
  for (const [method, path, payload] of writes) {
    expect(code(await send(method, path, payload, Anna.userId))).toEqual([409, 'OTHER_USER'])
  }
  const list = await t.app.inject({ method: 'GET', url: `/api/v1${url}/entries`, headers: Anna.headers })
  expect(list.json().entries).toEqual([])
})

test('mit der richtigen Person oder ohne Angabe geht sie', async () => {
  const { householdId, Ben, send, payment } = await setUp()
  const url = `/households/${householdId}/payments`
  expect((await send('POST', url, payment, Ben.userId)).statusCode).toBe(201)
  expect((await send('POST', url, payment)).statusCode).toBe(200)
  expect(code(await send('POST', url, payment, ''))).toEqual([409, 'OTHER_USER'])
})
