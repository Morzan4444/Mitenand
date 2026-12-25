import { and, eq } from 'drizzle-orm'
import { isMemberOn, memberStatus } from '../src/households/access.js'
import { isTimeZone, todayIn } from '../src/households/dates.js'
import { emailOutbox, households, invites, memberships, users } from '../src/db/schema.js'
import { createHousehold, createTestApp, createUser, whileLocked } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000

type TestApp = Awaited<ReturnType<typeof createTestApp>>
type Headers = Record<string, string>

let t: TestApp

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(START))

const later = (ms: number) => t.setNow(new Date(START.getTime() + ms))

function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, headers: Headers = {}, payload?: object, app = t.app) {
  return app.inject({ method, url: `/api/v1${url}`, headers, ...(payload && { payload }) })
}
const code = (res: Awaited<ReturnType<typeof call>>) => [res.statusCode, res.json().error?.code]

async function invite(householdId: string, headers: Headers, app = t.app) {
  const res = await call('POST', `/households/${householdId}/invites`, headers, undefined, app)
  expect(res.statusCode).toBe(201)
  return res.json() as { id: string; code: string; expiresAt: string }
}
const accept = (inviteCode: string, headers: Headers, app = t.app) =>
  call('POST', `/invites/${inviteCode}/accept`, headers, undefined, app)

const moveOut = (membershipId: string, leftOn: string, closedAt: Date | null = null) =>
  t.db.update(memberships).set({ leftOn, closedAt }).where(eq(memberships.id, membershipId))

describe('Kalendertage', () => {
  test.each([
    ['Europe/Zurich', '2027-01-31T22:59:59Z', '2027-01-31'],
    ['Europe/Zurich', '2027-01-31T23:00:00Z', '2027-02-01'],
    ['Europe/Zurich', '2027-07-31T22:00:00Z', '2027-08-01'],
    ['America/New_York', '2027-01-01T04:59:00Z', '2026-12-31'],
  ])('heute in %s um %s ist %s', (timezone, now, today) => {
    expect(todayIn(timezone, new Date(now))).toBe(today)
  })

  test.each([
    ['Europe/Zurich', true],
    ['UTC', true],
    ['Asia/Kolkata', true],
    ['Europe/Nirgendwo', false],
    ['+01:00', false],
    ['', false],
  ])('Zeitzone «%s» gültig: %s', (name, valid) => {
    expect(isTimeZone(name)).toBe(valid)
  })

  test('aktiv bis und mit Austrittstag, danach ausgezogen, zuletzt abgeschlossen', () => {
    const open = { leftOn: null, closedAt: null }
    const left = { leftOn: '2027-01-31', closedAt: null }
    expect(memberStatus(open, '2027-02-01')).toBe('active')
    expect(memberStatus(left, '2027-01-31')).toBe('active')
    expect(memberStatus(left, '2027-02-01')).toBe('movedOut')
    expect(memberStatus({ ...left, closedAt: START }, '2027-02-01')).toBe('closed')
  })

  test('Mitglied an einem Tag: Eintritts- und Austrittstag zählen mit', () => {
    const m = { joinedOn: '2027-01-10', leftOn: '2027-01-31' }
    const days = ['2027-01-09', '2027-01-10', '2027-01-31', '2027-02-01']
    expect(days.map((day) => isMemberOn(m, day))).toEqual([false, true, true, false])
    expect(isMemberOn({ ...m, leftOn: null }, '2030-01-01')).toBe(true)
  })
})

describe('WGs', () => {
  test('erstellen mit Standardwerten; die Person ist Admin ab heute in der Zeitzone der WG', async () => {
    t.setNow(new Date('2027-01-31T23:30:00Z'))
    const { headers } = await createUser(t.app, 'Anna')
    const res = await call('POST', '/households', headers, { name: ' WG Sonnenweg ' })
    expect(res.statusCode).toBe(201)
    const household = res.json()
    expect(household).toEqual({
      id: expect.any(String),
      name: 'WG Sonnenweg',
      currency: 'CHF',
      timezone: 'Europe/Zurich',
      me: { id: expect.any(String), role: 'admin', status: 'active' },
      openSettlements: [],
    })
    expect((await call('GET', '/households', headers)).json()).toEqual([household])
    expect((await call('GET', `/households/${household.id}`, headers)).json()).toEqual(household)
    expect((await call('GET', `/households/${household.id}/members`, headers)).json()).toEqual([
      { id: household.me.id, name: 'Anna', role: 'admin', joinedOn: '2027-02-01', leftOn: null, status: 'active', exitSetByAdmin: false, isSelf: true },
    ])
    const [row] = await t.db.select().from(households).where(eq(households.id, household.id))
    expect(row?.lastActivityAt).toEqual(t.now())
  })

  test('ohne Anmeldung: 401', async () => {
    expect(code(await call('GET', '/households'))).toEqual([401, 'UNAUTHENTICATED'])
    expect(code(await call('POST', '/households', {}, { name: 'WG' }))).toEqual([401, 'UNAUTHENTICATED'])
  })

  test.each([
    ['leerer Name', { name: ' ' }],
    ['fremde Währung', { name: 'WG', currency: 'JPY' }],
    ['unbekannte Zeitzone', { name: 'WG', timezone: 'Europe/Nirgendwo' }],
  ])('%s: 400', async (_, payload) => {
    const { headers } = await createUser(t.app, 'Anna')
    expect(code(await call('POST', '/households', headers, payload))).toEqual([400, 'VALIDATION_ERROR'])
  })

  test('eine Person ist in zwei WGs und sieht in jeder nur deren Mitglieder', async () => {
    const a = await createHousehold(t.app, ['Anna', 'Ben'])
    const b = await createHousehold(t.app, ['Caro', 'Dora'])
    const { headers } = a.members.Ben
    await accept((await invite(b.householdId, b.members.Caro.headers)).code, headers)

    const list = (await call('GET', '/households', headers)).json()
    expect(list.map((h: { id: string }) => h.id).sort()).toEqual([a.householdId, b.householdId].sort())
    const names = async (id: string) =>
      (await call('GET', `/households/${id}/members`, headers)).json().map((m: { name: string }) => m.name).sort()
    expect(await names(a.householdId)).toEqual(['Anna', 'Ben'])
    expect(await names(b.householdId)).toEqual(['Ben', 'Caro', 'Dora'])
  })

  test('Einstellungen ändern nur Admins; nicht Genanntes bleibt', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const url = `/households/${householdId}`
    const changed = await call('PATCH', url, members.Anna.headers, { name: 'Neu', currency: 'EUR' })
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toMatchObject({ name: 'Neu', currency: 'EUR', timezone: 'Europe/Zurich' })
    expect((await call('GET', url, members.Ben.headers)).json()).toMatchObject({ name: 'Neu', currency: 'EUR' })

    expect(code(await call('PATCH', url, members.Ben.headers, { name: 'x' }))).toEqual([403, 'ADMIN_REQUIRED'])
    for (const payload of [{}, { timezone: 'Nirgendwo' }, { currency: 'JPY' }]) {
      expect(code(await call('PATCH', url, members.Anna.headers, payload))).toEqual([400, 'VALIDATION_ERROR'])
    }
  })
})

describe('Einladungen', () => {
  test('der Code ist ohne Anmeldung prüfbar und verrät nur Name und Gültigkeit', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const created = await invite(householdId, members.Anna.headers)
    expect(created).toEqual({
      id: expect.any(String),
      code: expect.stringMatching(/^[\w-]{22,100}$/),
      expiresAt: new Date(START.getTime() + 7 * DAY).toISOString(),
    })
    const res = await call('GET', `/invites/${created.code}`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ householdName: 'WG Test', valid: true })
    expect((await call('GET', `/households/${householdId}/invites`, members.Anna.headers)).json()).toEqual([created])
  })

  test('mehrfach nutzbar; wer schon Mitglied ist, erhält 409', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { code: inviteCode } = await invite(householdId, members.Anna.headers)
    const ben = await createUser(t.app, 'Ben')
    const caro = await createUser(t.app, 'Caro')
    const joined = await accept(inviteCode, ben.headers)
    expect(joined.statusCode).toBe(200)
    expect(joined.json()).toMatchObject({ id: householdId, me: { role: 'member', status: 'active' } })
    expect((await accept(inviteCode, caro.headers)).statusCode).toBe(200)
    expect(code(await accept(inviteCode, ben.headers))).toEqual([409, 'ALREADY_MEMBER'])
    expect(code(await accept(inviteCode, {}))).toEqual([401, 'UNAUTHENTICATED'])
  })

  test('gilt 7 Tage, danach 410', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { code: inviteCode } = await invite(householdId, members.Anna.headers)
    const ben = await createUser(t.app, 'Ben')
    later(7 * DAY)
    expect(code(await accept(inviteCode, ben.headers))).toEqual([410, 'INVITE_INVALID'])
    expect((await call('GET', `/invites/${inviteCode}`)).json()).toEqual({ householdName: 'WG Test', valid: false })
    expect((await call('GET', `/households/${householdId}/invites`, members.Anna.headers)).json()).toEqual([])
    later(7 * DAY - 1)
    expect((await accept(inviteCode, ben.headers)).statusCode).toBe(200)
  })

  test('widerrufen: 410, andere Einladungen gelten weiter', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { headers } = members.Anna
    const revoked = await invite(householdId, headers)
    const kept = await invite(householdId, headers)
    const ben = await createUser(t.app, 'Ben')
    for (let i = 0; i < 2; i++) {
      expect((await call('DELETE', `/households/${householdId}/invites/${revoked.id}`, headers)).statusCode).toBe(204)
    }
    expect(code(await accept(revoked.code, ben.headers))).toEqual([410, 'INVITE_INVALID'])
    expect((await call('GET', `/invites/${revoked.code}`)).json().valid).toBe(false)
    expect((await call('GET', `/households/${householdId}/invites`, headers)).json()).toEqual([kept])
    expect((await accept(kept.code, ben.headers)).statusCode).toBe(200)
  })

  test.each([
    ['unbekannter', 'gibt-es-nicht'],
    ['ungültiger', 'un%20g%C3%BCltig'],
    ['zu langer', 'x'.repeat(200)],
    ['nicht dekodierbarer', '%zz'],
  ])('%s Code: 404', async (_, unknown) => {
    const { headers } = await createUser(t.app, 'Anna')
    expect(code(await call('GET', `/invites/${unknown}`))).toEqual([404, 'NOT_FOUND'])
    expect(code(await accept(unknown, headers))).toEqual([404, 'NOT_FOUND'])
  })

  test('Mitglieder ohne Adminrolle können Einladungen weder erstellen noch sehen noch widerrufen', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const { id } = await invite(householdId, members.Anna.headers)
    const url = `/households/${householdId}/invites`
    for (const [method, path] of [['POST', url], ['GET', url], ['DELETE', `${url}/${id}`]] as const) {
      expect(code(await call(method, path, members.Ben.headers))).toEqual([403, 'ADMIN_REQUIRED'])
    }
  })

  test('eine Einladung, die während des Annehmens widerrufen wird, gilt nicht mehr', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { id, code: inviteCode } = await invite(householdId, members.Anna.headers)
    const { headers } = await createUser(t.app, 'Ben')
    const [res] = await whileLocked(t.db, householdId, [() => accept(inviteCode, headers)], (tx) =>
      tx.update(invites).set({ revokedAt: START }).where(eq(invites.id, id)),
    )
    expect(code(res!)).toEqual([410, 'INVITE_INVALID'])
  })

  test('die Liste der Einladungen wartet nicht auf andere', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    await t.db.transaction(async (tx) => {
      await tx.select().from(households).where(eq(households.id, householdId)).for('update')
      const list = call('GET', `/households/${householdId}/invites`, members.Anna.headers)
      const timeout = new Promise((resolve) => setTimeout(resolve, 2000, 'timeout'))
      expect(await Promise.race([list, timeout])).toMatchObject({ statusCode: 200 })
    })
  })

  test('gleichzeitiges Annehmen durch dieselbe Person ergibt eine Mitgliedschaft', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { code: inviteCode } = await invite(householdId, members.Anna.headers)
    const { user, headers } = await createUser(t.app, 'Ben')
    const results = await Promise.all(Array.from({ length: 5 }, () => accept(inviteCode, headers)))
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409])
    expect(await t.db.$count(memberships, eq(memberships.userId, user.id))).toBe(1)
  })

  test('nach dem Auszug entsteht mit neuer Einladung eine neue Mitgliedschaft', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const { code: inviteCode } = await invite(householdId, members.Anna.headers)
    const { membershipId, userId, headers } = members.Ben
    await moveOut(membershipId, '2027-01-10')
    expect(code(await accept(inviteCode, headers))).toEqual([409, 'ALREADY_MEMBER'])

    later(DAY)
    expect(code(await accept(inviteCode, headers))).toEqual([410, 'INVITE_BEFORE_EXIT'])
    const { code: newCode } = await invite(householdId, members.Anna.headers)
    const rejoined = await accept(newCode, headers)
    expect(rejoined.statusCode).toBe(200)
    expect(rejoined.json().me.id).not.toBe(membershipId)
    const mine = and(eq(memberships.householdId, householdId), eq(memberships.userId, userId))
    const rows = await t.db.select().from(memberships).where(mine).orderBy(memberships.joinedOn)
    expect(rows.map((m) => [m.joinedOn, m.leftOn])).toEqual([['2027-01-10', '2027-01-10'], ['2027-01-11', null]])
    // The new membership counts, and the household is listed once.
    expect((await call('GET', `/households/${householdId}`, headers)).json().me.id).toBe(rejoined.json().me.id)
    expect((await call('GET', '/households', headers)).json()).toEqual([rejoined.json()])
  })
})

describe('Mitglieder', () => {
  test('die Liste enthält keine E-Mail-Adressen und zeigt den Status', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    await moveOut(members.Ben.membershipId, '2027-01-10')
    later(DAY)
    const res = await call('GET', `/households/${householdId}/members`, members.Anna.headers)
    expect(res.json()).toEqual([
      { id: members.Anna.membershipId, name: 'Anna', role: 'admin', joinedOn: '2027-01-10', leftOn: null, status: 'active', exitSetByAdmin: false, isSelf: true },
      { id: members.Ben.membershipId, name: 'Ben', role: 'member', joinedOn: '2027-01-10', leftOn: '2027-01-10', status: 'movedOut', exitSetByAdmin: false, isSelf: false },
    ])
    expect(res.body).not.toContain('@')
  })

  test('Admins ändern Rolle und Eintrittsdatum, andere nicht', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const url = `/households/${householdId}/members/${members.Ben.membershipId}`
    expect(code(await call('PATCH', url, members.Ben.headers, { role: 'admin' }))).toEqual([403, 'ADMIN_REQUIRED'])

    const moved = await call('PATCH', url, members.Anna.headers, { joinedOn: '2026-12-01' })
    expect(moved.statusCode).toBe(200)
    expect(moved.json()).toMatchObject({ id: members.Ben.membershipId, role: 'member', joinedOn: '2026-12-01' })
    const promoted = await call('PATCH', url, members.Anna.headers, { role: 'admin' })
    expect(promoted.json()).toMatchObject({ role: 'admin', joinedOn: '2026-12-01' })
    expect((await call('PATCH', `/households/${householdId}`, members.Ben.headers, { name: 'x' })).statusCode).toBe(200)
  })

  test.each([{}, { role: 'owner' }, { joinedOn: '2027-02-29' }, { joinedOn: '0000-01-01' }, { joinedOn: '1.2.2027' }])(
    'ungültige Änderung %j: 400',
    async (payload) => {
      const { householdId, members } = await createHousehold(t.app, ['Anna'])
      const url = `/households/${householdId}/members/${members.Anna.membershipId}`
      expect(code(await call('PATCH', url, members.Anna.headers, payload))).toEqual([400, 'VALIDATION_ERROR'])
    },
  )

  test('Eintritt nach dem Austritt: 400', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    await moveOut(members.Ben.membershipId, '2027-01-20')
    const url = `/households/${householdId}/members/${members.Ben.membershipId}`
    const res = await call('PATCH', url, members.Anna.headers, { joinedOn: '2027-01-21' })
    expect(code(res)).toEqual([400, 'JOINED_AFTER_LEFT'])
  })

  test('der letzten Admin-Person kann die Rolle nicht entzogen werden', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const { Anna, Ben } = members
    const setRole = (membershipId: string, role: string) =>
      call('PATCH', `/households/${householdId}/members/${membershipId}`, Anna.headers, { role })
    expect(code(await setRole(Anna.membershipId, 'member'))).toEqual([409, 'LAST_ADMIN'])

    // Somebody who is about to leave does not count as a remaining admin.
    await setRole(Ben.membershipId, 'admin')
    await moveOut(Ben.membershipId, '2027-01-31')
    expect(code(await setRole(Anna.membershipId, 'member'))).toEqual([409, 'LAST_ADMIN'])
    await t.db.update(memberships).set({ leftOn: null }).where(eq(memberships.id, Ben.membershipId))
    expect((await setRole(Anna.membershipId, 'member')).statusCode).toBe(200)
  })

  test('zwei Admins entziehen sich gleichzeitig die Rolle: eine Admin-Person bleibt', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const { Anna, Ben } = members
    const url = (m: typeof Anna) => `/households/${householdId}/members/${m.membershipId}`
    await call('PATCH', url(Ben), Anna.headers, { role: 'admin' })
    const results = await Promise.all([
      call('PATCH', url(Ben), Anna.headers, { role: 'member' }),
      call('PATCH', url(Anna), Ben.headers, { role: 'member' }),
    ])
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1)
    const admins = and(eq(memberships.householdId, householdId), eq(memberships.role, 'admin'))
    expect(await t.db.$count(memberships, admins)).toBe(1)
  })
})

describe('Grenzen', () => {
  async function appWith(env: Parameters<typeof createTestApp>[0] & object): Promise<TestApp> {
    const own = await createTestApp({ now: START, ...env })
    onTestFinished(() => own.close())
    return own
  }

  test('das 16. aktive Mitglied wird abgelehnt; Ausgezogene zählen nicht', async () => {
    const names = Array.from({ length: 15 }, (_, i) => `P${i}`)
    const { householdId, members } = await createHousehold(t.app, names)
    const { code: inviteCode } = await invite(householdId, members['P0']!.headers)
    const { headers } = await createUser(t.app, 'Letzte')
    expect(code(await accept(inviteCode, headers))).toEqual([409, 'LIMIT_REACHED'])
    await moveOut(members['P1']!.membershipId, '2027-01-10')
    later(DAY)
    expect((await accept(inviteCode, headers)).statusCode).toBe(200)
  })

  test('gleichzeitige Beitritte auf den letzten Platz: genau einer gelingt', async () => {
    const own = await appWith({ env: { LIMIT_MEMBERS: 2 } })
    const { householdId, members } = await createHousehold(own.app, ['Anna'])
    const { code: inviteCode } = await invite(householdId, members.Anna.headers, own.app)
    const people = await Promise.all(['Ben', 'Caro', 'Dora', 'Emil'].map((name) => createUser(own.app, name)))
    const results = await Promise.all(people.map((p) => accept(inviteCode, p.headers, own.app)))
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409])
    expect(await own.db.$count(memberships)).toBe(2)
  })

  test('die 6. WG einer Person wird abgelehnt, beim Erstellen und beim Beitreten, auch gleichzeitig', async () => {
    const { user, headers } = await createUser(t.app, 'Anna')
    const create = () => call('POST', '/households', headers, { name: 'WG' })
    const results = await Promise.all(Array.from({ length: 6 }, create))
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 201, 201, 201, 201, 409])

    const other = await createHousehold(t.app, ['Ben'])
    const { code: inviteCode } = await invite(other.householdId, other.members.Ben.headers)
    expect(code(await accept(inviteCode, headers))).toEqual([409, 'LIMIT_REACHED'])
    const [first] = await t.db.select().from(memberships).where(eq(memberships.userId, user.id))
    await moveOut(first!.id, '2027-01-10')
    later(DAY)
    expect((await accept(inviteCode, headers)).statusCode).toBe(200)
  })

  test('LIMIT_HOUSEHOLDS_TOTAL gilt über alle Personen, auch gleichzeitig', async () => {
    const own = await appWith({ env: { LIMIT_HOUSEHOLDS_TOTAL: 2 } })
    const people = await Promise.all(['Anna', 'Ben', 'Caro', 'Dora'].map((name) => createUser(own.app, name)))
    const results = await Promise.all(
      people.map((p) => call('POST', '/households', p.headers, { name: 'WG' }, own.app)),
    )
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 201, 409, 409])
    expect(results.find((r) => r.statusCode === 409)?.json().error.code).toBe('LIMIT_REACHED')
    expect(await own.db.$count(households)).toBe(2)
  })

  test('0 schaltet die Grenzen aus', async () => {
    const off = {
      LIMIT_MEMBERS: 0,
      LIMIT_HOUSEHOLDS_PER_USER: 0,
      LIMIT_HOUSEHOLDS_TOTAL: 0,
      LIMIT_HOUSEHOLD_CREATIONS_PER_DAY: 0,
    }
    const own = await appWith({ env: off })
    await createHousehold(own.app, Array.from({ length: 16 }, (_, i) => `P${i}`))
    const { headers } = await createUser(own.app, 'Anna')
    for (let i = 0; i < 6; i++) {
      expect((await call('POST', '/households', headers, { name: 'WG' }, own.app)).statusCode).toBe(201)
    }
  })
})

test('geschlossene Registrierung: ein gültiger Code lässt zu, tritt aber noch nicht bei', async () => {
  const own = await createTestApp({ now: START, env: { REGISTRATION_ENABLED: false } })
  onTestFinished(() => own.close())
  const { householdId, members } = await createHousehold(own.app, ['Anna'])
  const { headers } = members.Anna
  const register = (email: string, inviteCode: string) =>
    call('POST', '/auth/register', {}, { email, name: 'Ben', password: 'ein gutes passwort', inviteCode }, own.app)

  const revoked = await invite(householdId, headers, own.app)
  await call('DELETE', `/households/${householdId}/invites/${revoked.id}`, headers, undefined, own.app)
  expect(code(await register('ben@example.com', revoked.code))).toEqual([403, 'REGISTRATION_DISABLED'])

  const open = await invite(householdId, headers, own.app)
  expect((await register('ben@example.com', open.code)).statusCode).toBe(202)
  const [mail] = await own.db.select().from(emailOutbox).where(eq(emailOutbox.to, 'ben@example.com'))
  expect(mail?.text).toContain(`invite=${open.code}`)
  expect(await own.db.$count(users)).toBe(2)
  expect(await own.db.$count(memberships)).toBe(1)

  own.setNow(new Date(START.getTime() + 7 * DAY))
  expect(code(await register('caro@example.com', open.code))).toEqual([403, 'REGISTRATION_DISABLED'])

  // Codes cannot be guessed without limit.
  const guesses = await Promise.all(Array.from({ length: 21 }, (_, i) => register(`p${i}@example.com`, `code-${i}`)))
  expect(new Set(guesses.map((r) => r.statusCode))).toEqual(new Set([403, 429]))
})
