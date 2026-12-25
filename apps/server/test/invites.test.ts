import { eq } from 'drizzle-orm'
import { invites, memberships } from '../src/db/schema.js'
import { createHousehold, createTestApp, createUser, TEST_PASSWORD, whileLocked } from './helpers.js'

// What an invitation is worth after somebody left or lost their rights. The rest of invitations is
// in households.test.ts.

const noon = (day: string) => new Date(`${day}T12:00:00Z`)

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: noon('2027-01-10') })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(noon('2027-01-10')))

type Name = 'Anna' | 'Ben' | 'Caro'

/** Anna is the admin; everybody has lived there since 1 January. */
async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, householdId))
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, as: Name, payload?: object) =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  const ok = async (...args: Parameters<typeof call>) => {
    const res = await call(...args)
    expect([res.statusCode < 300, res.body]).toEqual([true, res.body])
    return res.body ? res.json() : undefined
  }
  const pathOf = (name: Name) => `/members/${members[name].membershipId}`
  const accept = (code: string, headers: Record<string, string>) =>
    t.app.inject({ method: 'POST', url: `/api/v1/invites/${code}/accept`, headers })
  return {
    householdId,
    members,
    call,
    invite: async (as: Name = 'Anna'): Promise<string> => (await ok('POST', '/invites', as)).code,
    open: async () => (await ok('GET', '/invites', 'Anna')).length,
    isValid: async (code: string) =>
      (await t.app.inject({ method: 'GET', url: `/api/v1/invites/${code}` })).json().valid as boolean,
    accept: async (code: string, name: Name) => answer(await accept(code, members[name].headers)),
    acceptAsStranger: async (code: string) => answer(await accept(code, (await createUser(t.app, 'Dora')).headers)),
    setExit: (name: Name, leftOn: string, as: Name = 'Anna') => ok('PUT', `${pathOf(name)}/exit`, as, { leftOn }),
    setRole: (name: Name, role: string, as: Name = 'Anna') => ok('PATCH', pathOf(name), as, { role }),
  }
}
const answer = (res: { statusCode: number; body: string }) => [res.statusCode, JSON.parse(res.body).error?.code]
const JOINED = [200, undefined]
const INVALID = [410, 'INVITE_INVALID']
const TOO_OLD = [410, 'INVITE_BEFORE_EXIT']

describe('Wer aus der WG entfernt wurde', () => {
  test('kommt mit dem alten Link nicht zurück, mit einem neuen schon', async () => {
    const wg = await setUp()
    const old = await wg.invite()
    await wg.setExit('Ben', '2027-01-09')
    expect(await wg.accept(old, 'Ben')).toEqual(INVALID)
    expect(await wg.isValid(old)).toBe(false)
    expect(await wg.open()).toBe(0)
    expect(await wg.accept(await wg.invite(), 'Ben')).toEqual(JOINED)
  })

  test('auch nicht mit einem Link, der vor dem letzten Tag entstand', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', '2027-01-12')
    const before = await wg.invite()
    t.setNow(noon('2027-01-12'))
    const onLastDay = await wg.invite()
    t.setNow(noon('2027-01-13'))
    expect(await wg.accept(before, 'Ben')).toEqual(TOO_OLD)
    expect(await wg.accept(onLastDay, 'Ben')).toEqual(TOO_OLD)
    // For everybody else these links are as good as before.
    expect(await wg.acceptAsStranger(before)).toEqual(JOINED)
    expect(await wg.accept(await wg.invite(), 'Ben')).toEqual(JOINED)
  })

  test('auch nicht, indem die Person ihren Auszug vorverlegt', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', '2027-01-12')
    const old = await wg.invite()
    await wg.setExit('Ben', '2027-01-09', 'Ben')
    expect(await wg.accept(old, 'Ben')).toEqual(INVALID)
  })

  test('auch nicht, wenn die Person ihren Auszug nachträglich mit einem früheren Datum einträgt', async () => {
    const wg = await setUp()
    t.setNow(noon('2027-01-07'))
    const old = await wg.invite()
    t.setNow(noon('2027-01-10'))
    await wg.setExit('Ben', '2027-01-05', 'Ben')
    expect(await wg.accept(old, 'Ben')).toEqual(TOO_OLD)
    t.setNow(new Date('2027-01-10T12:00:01Z'))
    expect(await wg.accept(await wg.invite(), 'Ben')).toEqual(JOINED)
  })

  test('es zählt der Tag in der Zeitzone der WG', async () => {
    const wg = await setUp()
    await wg.setExit('Ben', '2027-01-12')
    // Already 13 January in Zurich.
    t.setNow(new Date('2027-01-12T23:30:00Z'))
    expect(await wg.accept(await wg.invite(), 'Ben')).toEqual(JOINED)
  })

  test('gleichzeitig: der Link gilt nach dem Eintragen des Auszugs nicht mehr', async () => {
    const wg = await setUp()
    const old = await wg.invite()
    const results = await whileLocked<unknown>(t.db, wg.householdId, [
      () => wg.setExit('Ben', '2027-01-09'),
      () => wg.accept(old, 'Ben'),
    ])
    expect(results[1]).toEqual(INVALID)
  })
})

describe('Offene Einladungen enden', () => {
  test('wenn ein Admin die Rolle verliert', async () => {
    const wg = await setUp()
    await wg.setRole('Ben', 'admin')
    const old = await wg.invite('Ben')
    await wg.setRole('Ben', 'admin')
    expect(await wg.isValid(old)).toBe(true)
    await wg.setRole('Ben', 'member')
    expect(await wg.acceptAsStranger(old)).toEqual(INVALID)
  })

  test('wenn ein Admin auszieht', async () => {
    const wg = await setUp()
    await wg.setRole('Ben', 'admin')
    const old = await wg.invite('Ben')
    await wg.setExit('Ben', '2027-01-20', 'Ben')
    expect(await wg.acceptAsStranger(old)).toEqual(INVALID)
  })

  test('wenn ein Admin das Konto löscht', async () => {
    const wg = await setUp()
    await wg.setRole('Ben', 'admin')
    const old = await wg.invite('Ben')
    const { headers } = wg.members.Ben
    const payload = { password: TEST_PASSWORD }
    expect((await t.app.inject({ method: 'DELETE', url: '/api/v1/me', headers, payload })).statusCode).toBe(204)
    expect(await wg.acceptAsStranger(old)).toEqual(INVALID)
  })

  test('nicht, wenn jemand ohne Adminrolle selbst auszieht, und nur in dieser WG', async () => {
    const [wg, other] = [await setUp(), await setUp()]
    const [here, there] = [await wg.invite(), await other.invite()]
    await wg.setExit('Ben', '2027-01-20', 'Ben')
    expect(await wg.isValid(here)).toBe(true)
    await wg.setExit('Caro', '2027-01-20')
    expect([await wg.isValid(here), await other.isValid(there)]).toEqual([false, true])
  })
})

test('höchstens 10 offene Einladungen pro WG', async () => {
  const wg = await setUp()
  // The one with which Ben and Caro joined is still open.
  const codes = [await wg.invite()]
  for (let i = await wg.open(); i < 10; i++) codes.push(await wg.invite())
  expect(answer(await wg.call('POST', '/invites', 'Anna'))).toEqual([409, 'LIMIT_REACHED'])

  const [revoked] = await t.db.select().from(invites).where(eq(invites.code, codes[0]!))
  expect((await wg.call('DELETE', `/invites/${revoked!.id}`, 'Anna')).statusCode).toBe(204)
  await wg.invite()
  const results = await whileLocked(t.db, wg.householdId, [() => wg.call('POST', '/invites', 'Anna')])
  expect(results.map(answer)).toEqual([[409, 'LIMIT_REACHED']])
  // Expired ones do not count.
  t.setNow(noon('2027-01-18'))
  await wg.invite()
})
