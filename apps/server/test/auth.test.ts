import { desc, eq, isNotNull } from 'drizzle-orm'
import { ipKey } from '../src/auth/throttle.js'
import { deleteExpired } from '../src/auth/service.js'
import { loadConfig } from '../src/config.js'
import { emailOutbox, emailTokens, invites, sessions, throttles, users } from '../src/db/schema.js'
import { sendPendingMails, type Mail } from '../src/mail/outbox.js'
import { createHousehold, createTestApp, createUser, TEST_PASSWORD } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const PASSWORD = 'ein gutes passwort'

let t: Awaited<ReturnType<typeof createTestApp>>
let ip = 0

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  t.setNow(START)
  ip++
})

const later = (ms: number) => t.setNow(new Date(START.getTime() + ms))

// Every test comes from its own address so that the limits per IP do not interfere.
const post = (path: string, payload: object = {}, headers: Record<string, string> = {}, app = t.app) =>
  app.inject({ method: 'POST', url: `/api/v1/auth/${path}`, payload, headers, remoteAddress: `10.0.0.${ip}` })
const getMe = (headers: Record<string, string>) => t.app.inject({ url: '/api/v1/me', headers })

let counter = 0
const newEmail = () => `person-${++counter}@example.com`

const mailsTo = (email: string) =>
  t.db.select().from(emailOutbox).where(eq(emailOutbox.to, email)).orderBy(desc(emailOutbox.id))

/** The URL in the latest mail to this address. */
async function latestLink(email: string) {
  const [mail] = await mailsTo(email)
  const link = mail?.text?.match(/http\S+/)?.[0]
  if (!link) throw new Error(`no link for ${email}`)
  const url = new URL(link)
  return { url, params: new URLSearchParams(url.hash.slice(1)) }
}
const latestToken = async (email: string) => (await latestLink(email)).params.get('token')!

const sessionCookie = (res: Awaited<ReturnType<typeof post>>, name = 'wg_session') => {
  const cookie = res.cookies.find((c) => c.name === name)
  if (!cookie) throw new Error('no session cookie')
  return cookie
}

async function registerVerified(name = 'Anna') {
  const email = newEmail()
  await post('register', { email, name, password: PASSWORD })
  const res = await post('verify', { token: await latestToken(email), password: PASSWORD })
  expect(res.statusCode).toBe(200)
  return { email, token: sessionCookie(res).value }
}

describe('Registrieren und Bestätigen', () => {
  test('registrieren, bestätigen, anmelden, Name abrufen', async () => {
    const email = newEmail()
    const registered = await post('register', { email, name: 'Anna', password: PASSWORD })
    expect(registered.statusCode).toBe(202)

    const early = await post('login', { email, password: PASSWORD })
    expect(early.statusCode).toBe(401)
    expect(early.json().error).toEqual({
      code: 'INVALID_CREDENTIALS',
      message: expect.stringContaining('bestätigt'),
    })
    expect(early.cookies).toEqual([])

    const verified = await post('verify', { token: await latestToken(email), password: PASSWORD })
    expect(verified.statusCode).toBe(200)
    expect(verified.json()).toEqual({ id: expect.any(String), email, name: 'Anna' })

    const login = await post('login', { email, password: PASSWORD })
    expect(login.statusCode).toBe(200)
    expect(login.json()).toEqual(verified.json())
    for (const res of [verified, login]) {
      const me = await getMe({ cookie: `wg_session=${sessionCookie(res).value}` })
      expect(me.statusCode).toBe(200)
      expect(me.json()).toEqual({ id: expect.any(String), email, name: 'Anna' })
    }
  })

  test('das Token steht nur im Fragment des Links, der Einladungscode wandert mit', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Ben', password: PASSWORD, inviteCode: 'abc-123' })
    const { url, params } = await latestLink(email)
    expect(url.origin + url.pathname + url.search).toBe('http://localhost:3000/verify')
    expect(params.get('invite')).toBe('abc-123')
    expect(params.get('token')).toMatch(/^[\w-]{43}$/)
  })

  test('die Datenbank enthält weder Passwort noch Token im Klartext', async () => {
    const { email, token } = await registerVerified()
    await post('forgot', { email })
    const [user] = await t.db.select().from(users).where(eq(users.email, email))
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/)
    const stored = JSON.stringify([await t.db.select().from(sessions), await t.db.select().from(emailTokens)])
    expect(stored).not.toContain(token)
    expect(stored).not.toContain(await latestToken(email))
  })

  test('Adressen werden getrimmt und ohne Gross-/Kleinschreibung verglichen', async () => {
    const { email } = await registerVerified()
    const res = await post('login', { email: `  ${email.toUpperCase()} `, password: PASSWORD })
    expect(res.statusCode).toBe(200)
  })

  test('bekannte und unbekannte Adresse: gleiche Antwort, die bekannte Person erhält einen Hinweis', async () => {
    const { email } = await registerVerified()
    const other = newEmail()
    const known = await post('register', { email, name: 'Mallory', password: 'anderes passwort' })
    const unknown = await post('register', { email: other, name: 'Mallory', password: 'anderes passwort' })
    expect([known.statusCode, known.body]).toEqual([unknown.statusCode, unknown.body])
    expect(Object.keys(known.headers)).toEqual(Object.keys(unknown.headers))

    const [notice] = await mailsTo(email)
    expect(notice?.text).toContain('bereits ein Konto')
    expect(notice?.text).not.toContain('token')
    expect((await post('login', { email, password: PASSWORD })).json().name).toBe('Anna')
  })

  test('registrieren und anmelden verrät nicht, ob es zur Adresse ein Konto gibt', async () => {
    const { email: known } = await registerVerified()
    const attempt = async (email: string) => {
      const credentials = { email, password: 'fremdes passwort' }
      const registered = await post('register', { ...credentials, name: 'Mallory' })
      const login = await post('login', credentials)
      return [registered, login].map((res) => [res.statusCode, res.body, Object.keys(res.headers)])
    }
    const onKnown = await attempt(known)
    expect(onKnown).toEqual(await attempt(newEmail()))
    expect(onKnown[1]?.[0]).toBe(401)
  })

  test('mit dem Link einer fremden Registrierung lässt sich das Konto nicht aktivieren', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: PASSWORD })
    const annas = await latestToken(email)
    await post('register', { email, name: 'Mallory', password: 'fremdes passwort' })
    const mallorys = await latestToken(email)

    const foreign = await post('verify', { token: mallorys, password: PASSWORD })
    expect(foreign.statusCode).toBe(400)
    expect(foreign.json().error.code).toBe('WRONG_PASSWORD')
    expect(foreign.cookies).toEqual([])
    const [pending] = await t.db.select().from(users).where(eq(users.email, email))
    expect(pending?.emailVerifiedAt).toBeNull()

    expect((await post('verify', { token: annas, password: PASSWORD })).json().name).toBe('Anna')
    expect((await post('login', { email, password: PASSWORD })).statusCode).toBe(200)
    expect((await post('login', { email, password: 'fremdes passwort' })).statusCode).toBe(401)
    const late = await post('verify', { token: mallorys, password: 'fremdes passwort' })
    expect(late.json().error.code).toBe('INVALID_TOKEN')
  })

  test('ein falsches Passwort verbraucht den Bestätigungslink nicht', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: PASSWORD })
    const token = await latestToken(email)
    expect((await post('verify', { token, password: 'falsches passwort' })).json().error.code).toBe('WRONG_PASSWORD')
    expect((await post('verify', { token, password: PASSWORD })).statusCode).toBe(200)
  })

  test('ab dem 11. Versuch in 15 Minuten sperrt ein Bestätigungslink, auch von anderen IP-Adressen', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: PASSWORD })
    const token = await latestToken(email)
    const wrong = await Promise.all(
      Array.from({ length: 10 }, () => post('verify', { token, password: 'falsches passwort' })),
    )
    expect(new Set(wrong.map((r) => r.statusCode))).toEqual(new Set([400]))
    ip++
    expect((await post('verify', { token, password: PASSWORD })).statusCode).toBe(429)
    later(15 * MINUTE)
    expect((await post('verify', { token, password: PASSWORD })).statusCode).toBe(200)
  })

  test('eine IP-Adresse kann nicht beliebig viele Bestätigungslinks durchprobieren', async () => {
    const attempt = (_: unknown, i: number) => post('verify', { token: `unbekannt-${i}`, password: PASSWORD })
    const results = await Promise.all(Array.from({ length: 51 }, attempt))
    expect(results.filter((r) => r.statusCode === 400)).toHaveLength(50)
    expect(results.filter((r) => r.statusCode === 429)).toHaveLength(1)
  })

  test('gleichzeitiges Registrieren derselben Adresse ergibt ein Konto', async () => {
    const email = newEmail()
    const results = await Promise.all(
      ['A', 'B', 'C'].map((name) => post('register', { email, name, password: PASSWORD })),
    )
    expect(results.map((r) => r.statusCode)).toEqual([202, 202, 202])
    expect(await t.db.select().from(users).where(eq(users.email, email))).toHaveLength(1)
  })

  test('der Bestätigungslink gilt 24 Stunden', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: PASSWORD })
    const token = await latestToken(email)
    later(24 * HOUR)
    const late = await post('verify', { token, password: PASSWORD })
    expect(late.statusCode).toBe(400)
    expect(late.json().error.code).toBe('INVALID_TOKEN')
    later(24 * HOUR - 1)
    expect((await post('verify', { token, password: PASSWORD })).statusCode).toBe(200)
  })

  test('der Bestätigungslink gilt nur einmal, auch bei gleichzeitigen Anfragen', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: PASSWORD })
    const token = await latestToken(email)
    const results = await Promise.all([1, 2, 3].map(() => post('verify', { token, password: PASSWORD })))
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 400, 400])
  })

  test.each([
    ['Passwort mit 9 Zeichen', { password: '123456789' }],
    ['Passwort mit 201 Zeichen', { password: 'x'.repeat(201) }],
    ['ungültige Adresse', { email: 'anna' }],
    ['leerer Name', { name: '  ' }],
    ['Steuerzeichen im Namen', { name: 'An\u0000na' }],
  ])('%s: 400', async (_, change) => {
    const res = await post('register', { email: newEmail(), name: 'Anna', password: PASSWORD, ...change })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('VALIDATION_ERROR')
  })

  test('REGISTRATION_ENABLED=false: 403, auch mit unbekanntem Einladungscode', async () => {
    const closed = await createTestApp({ env: { REGISTRATION_ENABLED: false } })
    onTestFinished(() => closed.close())
    for (const invite of [{}, { inviteCode: 'gibt-es-nicht' }]) {
      const res = await post('register', { email: newEmail(), name: 'Anna', password: PASSWORD, ...invite }, {}, closed.app)
      expect(res.statusCode).toBe(403)
      expect(res.json().error.code).toBe('REGISTRATION_DISABLED')
    }
    expect(await closed.db.select().from(users)).toEqual([])
  })
})

describe('Anmelden', () => {
  test('falsches Passwort und unbekannte Adresse ergeben dieselbe Antwort', async () => {
    const { user } = await createUser(t.app, 'Anna')
    const wrong = await post('login', { email: user.email, password: 'falsches passwort' })
    const unknown = await post('login', { email: newEmail(), password: 'falsches passwort' })
    expect(wrong.statusCode).toBe(401)
    expect(wrong.json().error.code).toBe('INVALID_CREDENTIALS')
    expect([unknown.statusCode, unknown.body]).toEqual([wrong.statusCode, wrong.body])
  })

  test('ändert sich das Passwort während der Anmeldung, entsteht keine Sitzung', async () => {
    const { user } = await createUser(t.app, 'Anna')
    const before = await t.db.$count(sessions, eq(sessions.userId, user.id))
    const login = await t.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash: 'geändert' }).where(eq(users.id, user.id))
      // Still sees the old hash, then has to wait for this transaction.
      const pending = post('login', { email: user.email, password: TEST_PASSWORD })
      await new Promise((resolve) => setTimeout(resolve, 200))
      return { pending }
    })
    expect((await login.pending).statusCode).toBe(401)
    expect(await t.db.$count(sessions, eq(sessions.userId, user.id))).toBe(before)
  })

  test('verschieden kodierte Umlaute sind dasselbe Passwort', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: 'zürcher geschnetzeltes'.normalize('NFC') })
    await post('verify', { token: await latestToken(email), password: 'zürcher geschnetzeltes' })
    const res = await post('login', { email, password: 'zürcher geschnetzeltes'.normalize('NFD') })
    expect(res.statusCode).toBe(200)
  })

  test('ab dem 11. Versuch in 15 Minuten 429, danach geht es wieder', async () => {
    const { user } = await createUser(t.app, 'Anna')
    for (let i = 0; i < 10; i++) {
      later(i * MINUTE)
      expect((await post('login', { email: user.email, password: 'falsches passwort' })).statusCode).toBe(401)
    }
    const right = { email: user.email, password: TEST_PASSWORD }
    const blocked = await post('login', right)
    expect(blocked.statusCode).toBe(429)
    expect(blocked.json().error.code).toBe('TOO_MANY_REQUESTS')
    later(15 * MINUTE)
    expect((await post('login', right)).statusCode).toBe(200)
  })

  test('wer mit falschen Passwörtern probiert, sperrt niemanden in einem anderen Netz aus', async () => {
    const { user } = await createUser(t.app, 'Ben')
    const login = (password: string, remoteAddress: string) => {
      const payload = { email: user.email, password }
      return t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload, remoteAddress })
    }
    for (let i = 0; i < 10; i++) await login('falsches passwort', '203.0.113.66')
    expect((await login(TEST_PASSWORD, '203.0.113.66')).statusCode).toBe(429)
    expect((await login(TEST_PASSWORD, '198.51.100.9')).statusCode).toBe(200)
    // A success in one network gives nothing back to the other.
    expect((await login(TEST_PASSWORD, '203.0.113.66')).statusCode).toBe(429)
  })

  test('verteilte Versuche: nach 100 in 15 Minuten ist ein Konto für alle Netze gesperrt, bis zum Reset', async () => {
    const { user } = await createUser(t.app, 'Ben')
    const login = (password: string, remoteAddress: string) => {
      const payload = { email: user.email, password }
      return t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload, remoteAddress })
    }
    // Successful ones in between do not count and do not start the counter again.
    for (let i = 0; i < 3; i++) expect((await login(TEST_PASSWORD, '198.51.100.9')).statusCode).toBe(200)
    const guesses = Array.from({ length: 99 }, (_, i) => login('falsches passwort', `203.0.113.${i % 10}`))
    expect((await Promise.all(guesses)).map((r) => r.statusCode)).toEqual(Array(99).fill(401))
    expect((await login(TEST_PASSWORD, '198.51.100.9')).statusCode).toBe(200)
    expect((await login('falsches passwort', '203.0.113.200')).statusCode).toBe(401)
    expect((await login(TEST_PASSWORD, '198.51.100.9')).statusCode).toBe(429)

    await post('forgot', { email: user.email })
    const token = await latestToken(user.email)
    expect((await post('reset', { token, password: 'neues passwort' })).statusCode).toBe(204)
    const keys = (await t.db.select().from(throttles)).map((row) => row.key)
    expect(keys.filter((key) => key.includes(user.email) && key.startsWith('login:'))).toEqual([])
    for (const address of ['198.51.100.9', '203.0.113.0']) {
      expect((await login('neues passwort', address)).statusCode).toBe(200)
    }
  }, 30_000)

  test('ein IPv6-Anschluss (/56) oder ein /48 sperrt niemanden in einem anderen Netz aus', async () => {
    const wrong = (email: string, addresses: string[]) => {
      const payload = { email, password: 'falsches passwort' }
      const url = '/api/v1/auth/login'
      return Promise.all(addresses.map((remoteAddress) => t.app.inject({ method: 'POST', url, payload, remoteAddress })))
    }
    const refused = (results: { statusCode: number }[]) => results.filter((r) => r.statusCode === 401).length
    const right = async (email: string, remoteAddress: string) => {
      const payload = { email, password: TEST_PASSWORD }
      return (await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload, remoteAddress })).statusCode
    }
    const { user: anna } = await createUser(t.app, 'Anna')
    // Ten networks (/64) of one connection, ten attempts each.
    const connection = Array.from({ length: 100 }, (_, i) => `2001:db8:a:77${(i % 10) + 10}::1`)
    expect(refused(await wrong(anna.email, connection))).toBe(10)
    expect(await right(anna.email, '2001:db8:a:77ff::1')).toBe(429)
    // The neighbour with the same provider, and somewhere else.
    expect(await right(anna.email, '2001:db8:a:7800::1')).toBe(200)
    expect(await right(anna.email, '198.51.100.9')).toBe(200)

    const { user: ben } = await createUser(t.app, 'Ben')
    const site = Array.from({ length: 100 }, (_, i) => `2001:db8:b:${(i % 20) + 10}00::1`)
    expect(refused(await wrong(ben.email, site))).toBe(40)
    expect(await right(ben.email, '198.51.100.9')).toBe(200)
  }, 30_000)

  test('ein IPv6-Anschluss (/56) probiert nicht mehr Konten durch als eine Adresse, ein /48 viermal so viele', async () => {
    const attempts = async (addresses: string[]) => {
      const send = (remoteAddress: string) => {
        const payload = { email: newEmail(), password: 'x' }
        return t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload, remoteAddress })
      }
      return (await Promise.all(addresses.map(send))).filter((r) => r.statusCode === 401).length
    }
    const of = (count: number, address: (i: number) => string) => Array.from({ length: count }, (_, i) => address(i))
    expect(await attempts(of(60, (i) => `2001:db8:c:77${i + 10}::1`))).toBe(50)
    expect(await attempts(of(180, (i) => `2001:db8:c:${(i % 45) + 10}00::1`))).toBe(150)
    expect(await attempts(['2001:db8:d::1'])).toBe(1)
  }, 60_000)

  test('gleichzeitige Versuche umgehen die Grenze nicht', async () => {
    const { user } = await createUser(t.app, 'Anna')
    const results = await Promise.all(
      Array.from({ length: 15 }, () => post('login', { email: user.email, password: 'falsches passwort' })),
    )
    expect(results.filter((r) => r.statusCode === 401)).toHaveLength(10)
    expect(results.filter((r) => r.statusCode === 429)).toHaveLength(5)
  })

  test('auch unbekannte Adressen werden begrenzt', async () => {
    const email = newEmail()
    const codes = []
    for (let i = 0; i < 11; i++) codes.push((await post('login', { email, password: 'x' })).statusCode)
    expect(codes).toEqual([...Array(10).fill(401), 429])
  })

  test('eine erfolgreiche Anmeldung setzt die Versuche des Kontos zurück', async () => {
    const { user } = await createUser(t.app, 'Anna')
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 9; i++) await post('login', { email: user.email, password: 'falsches passwort' })
      expect((await post('login', { email: user.email, password: TEST_PASSWORD })).statusCode).toBe(200)
    }
  })

  test('eine IP-Adresse kann nicht beliebig viele Konten durchprobieren', async () => {
    const attempt = () => post('login', { email: newEmail(), password: 'x' })
    const results = await Promise.all(Array.from({ length: 50 }, attempt))
    expect(new Set(results.map((r) => r.statusCode))).toEqual(new Set([401]))
    expect((await attempt()).statusCode).toBe(429)

    const spoofed = await post('login', { email: newEmail(), password: 'x' }, { 'x-forwarded-for': '203.0.113.9' })
    expect(spoofed.statusCode).toBe(429)
    ip++
    expect((await attempt()).statusCode).toBe(401)
  })

  test.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:db8:1:2::9', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['::1', '0:0:0:0'],
  ])('IPv6 zählt pro /64-Netz: %s', (address, key) => {
    expect(ipKey(address)).toBe(key)
  })
})

describe('Sitzungen', () => {
  test('dasselbe Token gilt als Cookie und als Bearer', async () => {
    const { token } = await registerVerified()
    expect((await getMe({ cookie: `wg_session=${token}` })).statusCode).toBe(200)
    expect((await getMe({ authorization: `Bearer ${token}` })).statusCode).toBe(200)
  })

  test.each<[string, Record<string, string>]>([
    ['ohne Token', {}],
    ['mit falschem Bearer', { authorization: 'Bearer falsch' }],
    ['mit falschem Cookie', { cookie: 'wg_session=falsch' }],
  ])('%s: 401', async (_, headers) => {
    const res = await getMe(headers)
    expect(res.statusCode).toBe(401)
    expect(res.json().error.code).toBe('UNAUTHENTICATED')
  })

  test('das Cookie ist geschützt, Secure nur bei HTTPS, und Origin wird mit PUBLIC_URL verglichen', async () => {
    const { user } = await createUser(t.app, 'Anna')
    const plain = sessionCookie(await post('login', { email: user.email, password: TEST_PASSWORD }))
    expect(plain).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/', maxAge: (90 * DAY) / 1000 })
    expect(plain.secure).toBeUndefined()

    // As loaded, here with a slash at the end.
    const { PUBLIC_URL } = loadConfig({ ...process.env, PUBLIC_URL: 'https://wg.example.com/' })
    const https = await createTestApp({ env: { PUBLIC_URL } })
    onTestFinished(() => https.close())
    const { user: ben } = await createUser(https.app, 'Ben')
    const res = await post('login', { email: ben.email, password: TEST_PASSWORD }, {}, https.app)
    // With this prefix, browsers refuse a cookie that another host of the same domain has set.
    const { value, ...attributes } = sessionCookie(res, '__Host-wg_session')
    expect(attributes).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' })
    expect(attributes).not.toHaveProperty('domain')
    const me = async (cookie: string) =>
      (await https.app.inject({ url: '/api/v1/me', headers: { cookie } })).statusCode
    expect(await me(`wg_session=${value}`)).toBe(401)

    const rename = async (origin: string) => {
      const headers = { cookie: `__Host-wg_session=${value}`, origin }
      const payload = { name: 'Ben' }
      return (await https.app.inject({ method: 'PATCH', url: '/api/v1/me', headers, payload })).statusCode
    }
    expect([await rename('https://wg.example.com'), await rename('http://wg.example.com')]).toEqual([200, 403])
  })

  test('90 Tage gleitend: Benutzung verlängert Sitzung und Cookie', async () => {
    const { token } = await registerVerified()
    const headers = { cookie: `wg_session=${token}` }
    expect((await getMe(headers)).cookies).toEqual([])

    later(80 * DAY)
    expect(sessionCookie(await getMe(headers))).toMatchObject({ value: token, maxAge: (90 * DAY) / 1000 })
    later(169 * DAY)
    expect((await getMe(headers)).statusCode).toBe(200)
    later((169 + 90) * DAY)
    expect((await getMe(headers)).statusCode).toBe(401)
  })

  test('Name ändern', async () => {
    const { headers } = await createUser(t.app, 'Anna')
    const res = await t.app.inject({ method: 'PATCH', url: '/api/v1/me', headers, payload: { name: ' Anna B. ' } })
    expect(res.statusCode).toBe(200)
    expect(res.json().name).toBe('Anna B.')
    expect((await getMe(headers)).json().name).toBe('Anna B.')
  })

  test.each<[string, Record<string, string>, number]>([
    ['eigenem', { origin: 'http://localhost:3000' }, 200],
    ['fremdem', { origin: 'https://evil.example' }, 403],
    ['undurchsichtigem', { origin: 'null' }, 403],
    ['fehlendem', {}, 403],
  ])('schreiben mit Cookie und %s Origin', async (_, origin, status) => {
    const { token } = await registerVerified()
    const headers = { cookie: `wg_session=${token}`, ...origin }
    const patch = await t.app.inject({ method: 'PATCH', url: '/api/v1/me', headers, payload: { name: 'Neu' } })
    expect(patch.statusCode).toBe(status)
    expect((await getMe(headers)).json().name).toBe(status === 200 ? 'Neu' : 'Anna')
    expect((await post('logout', {}, headers)).statusCode).toBe(status === 200 ? 204 : 403)
    expect((await getMe(headers)).statusCode).toBe(status === 200 ? 401 : 200)
  })

  test('Abmelden beendet nur diese Sitzung, löscht das Cookie und ist wiederholbar', async () => {
    const { email, token } = await registerVerified()
    const other = sessionCookie(await post('login', { email, password: PASSWORD })).value
    const headers = { cookie: `wg_session=${token}`, origin: 'http://localhost:3000' }
    for (let i = 0; i < 2; i++) {
      const res = await post('logout', {}, headers)
      expect(res.statusCode).toBe(204)
      expect(sessionCookie(res)).toMatchObject({ value: '', path: '/' })
    }
    expect((await getMe({ cookie: `wg_session=${token}` })).statusCode).toBe(401)
    expect((await getMe({ cookie: `wg_session=${other}` })).statusCode).toBe(200)
  })

  test.each<[string, Record<string, string>, number]>([
    ['einer fremden Seite', { origin: 'https://evil.example' }, 403],
    ['unbekannter Herkunft', {}, 403],
    ['der eigenen Seite', { origin: 'http://localhost:3000' }, 204],
    ['einer App mit Bearer', { authorization: 'Bearer unbekannt' }, 204],
  ])('Abmelden ohne Cookie von %s', async (_, headers, status) => {
    const res = await post('logout', {}, headers)
    expect([res.statusCode, res.cookies.length]).toEqual([status, status === 204 ? 1 : 0])
  })
})

describe('Passwort vergessen', () => {
  test('bekannte und unbekannte Adresse: gleiche Antwort, Mail nur an die bekannte', async () => {
    const { user } = await createUser(t.app, 'Anna')
    const stranger = newEmail()
    const known = await post('forgot', { email: user.email })
    const unknown = await post('forgot', { email: stranger })
    expect(known.statusCode).toBe(202)
    expect([unknown.statusCode, unknown.body]).toEqual([known.statusCode, known.body])
    expect(Object.keys(unknown.headers)).toEqual(Object.keys(known.headers))
    const { url } = await latestLink(user.email)
    expect(url.pathname + url.search).toBe('/reset')
    expect(await mailsTo(stranger)).toEqual([])
  })

  test('wird das Konto währenddessen gelöscht, ist die Antwort dieselbe', async () => {
    const { user } = await createUser(t.app, 'Anna')
    const pending = await t.db.transaction(async (tx) => {
      await tx.delete(users).where(eq(users.id, user.id))
      const request = post('forgot', { email: user.email })
      void request.then(() => {})
      await new Promise((resolve) => setTimeout(resolve, 200))
      return { request }
    })
    expect((await pending.request).statusCode).toBe(202)
    expect(await mailsTo(user.email)).toEqual([])
  })

  test('auch ohne Konto dauert die Antwort so lange wie mit', async () => {
    const start = performance.now()
    await post('forgot', { email: newEmail() })
    expect(performance.now() - start).toBeGreaterThan(140)
  })

  test('neues Passwort setzen: alte Sitzungen und alle Links ungültig, Sperre aufgehoben', async () => {
    const { user, headers } = await createUser(t.app, 'Anna')
    await post('forgot', { email: user.email })
    const first = await latestToken(user.email)
    await post('forgot', { email: user.email })
    const token = await latestToken(user.email)
    for (let i = 0; i < 10; i++) await post('login', { email: user.email, password: 'falsches passwort' })

    expect((await post('reset', { token, password: 'neues passwort' })).statusCode).toBe(204)
    expect((await getMe(headers)).statusCode).toBe(401)
    for (const used of [token, first]) {
      expect((await post('reset', { token: used, password: 'noch ein passwort' })).statusCode).toBe(400)
    }
    expect((await post('login', { email: user.email, password: TEST_PASSWORD })).statusCode).toBe(401)
    expect((await post('login', { email: user.email, password: 'neues passwort' })).statusCode).toBe(200)
  })

  test('der Reset-Link gilt 1 Stunde', async () => {
    const { user } = await createUser(t.app, 'Anna')
    await post('forgot', { email: user.email })
    const token = await latestToken(user.email)
    later(HOUR)
    expect((await post('reset', { token, password: 'neues passwort' })).json().error.code).toBe('INVALID_TOKEN')
    later(HOUR - 1)
    expect((await post('reset', { token, password: 'neues passwort' })).statusCode).toBe(204)
  })

  test('der Reset-Link gilt nur einmal, auch bei gleichzeitigen Anfragen', async () => {
    const { user } = await createUser(t.app, 'Anna')
    await post('forgot', { email: user.email })
    const token = await latestToken(user.email)
    const attempts = Array.from({ length: 12 }, (_, i) => post('reset', { token, password: `neues passwort ${i}` }))
    const results = await Promise.all(attempts)
    expect(results.filter((r) => r.statusCode === 204)).toHaveLength(1)
    expect(results.filter((r) => r.statusCode === 400)).toHaveLength(11)
    const winner = results.findIndex((r) => r.statusCode === 204)
    expect((await post('login', { email: user.email, password: `neues passwort ${winner}` })).statusCode).toBe(200)
  })

  test('ein zu kurzes Passwort verbraucht den Link nicht', async () => {
    const { user } = await createUser(t.app, 'Anna')
    await post('forgot', { email: user.email })
    const token = await latestToken(user.email)
    expect((await post('reset', { token, password: 'kurz' })).statusCode).toBe(400)
    expect((await post('reset', { token, password: 'neues passwort' })).statusCode).toBe(204)
  })

  test('nach dem Reset eines nie bestätigten Kontos bleibt kein fremder Name', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Von Fremden gewählt', password: PASSWORD })
    await post('forgot', { email })
    await post('reset', { token: await latestToken(email), password: 'neues passwort' })
    expect((await post('login', { email, password: 'neues passwort' })).json().name).toBe('Ohne Namen')

    // A confirmed name was chosen by the person.
    const { user } = await createUser(t.app, 'Anna')
    await post('forgot', { email: user.email })
    await post('reset', { token: await latestToken(user.email), password: 'neues passwort' })
    expect((await post('login', { email: user.email, password: 'neues passwort' })).json().name).toBe('Anna')
  })

  test('Bestätigungs- und Reset-Token sind nicht austauschbar', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: PASSWORD })
    const verifyToken = await latestToken(email)
    await post('forgot', { email })
    const resetToken = await latestToken(email)
    expect((await post('reset', { token: verifyToken, password: 'neues passwort' })).statusCode).toBe(400)
    expect((await post('verify', { token: resetToken, password: PASSWORD })).statusCode).toBe(400)
  })

  test('der Reset bestätigt auch die Adresse und entwertet offene Bestätigungslinks', async () => {
    const email = newEmail()
    await post('register', { email, name: 'Anna', password: PASSWORD })
    const verifyToken = await latestToken(email)
    await post('forgot', { email })
    await post('reset', { token: await latestToken(email), password: 'neues passwort' })
    expect((await post('login', { email, password: 'neues passwort' })).statusCode).toBe(200)
    expect((await post('verify', { token: verifyToken, password: PASSWORD })).statusCode).toBe(400)
  })
})

test('die Mails zum Konto nennen die App beim Namen', async () => {
  const { email } = await registerVerified()
  await post('register', { email, name: 'Anna', password: PASSWORD })
  await post('forgot', { email })
  const texts = (await mailsTo(email)).map((mail) => mail.text)
  expect(texts).toEqual(Array(3).fill(expect.stringContaining('Mitenand')))
})

describe('Schutz vor Mailfluten', () => {
  test('höchstens 5 Mails pro Stunde an eine Adresse, egal ob bekannt', async () => {
    const { user } = await createUser(t.app, 'Anna')
    for (const email of [user.email, newEmail()]) {
      const codes = []
      for (let i = 0; i < 6; i++) codes.push((await post('forgot', { email })).statusCode)
      // The sixth sends nothing, but does not say so: a stranger may have used up the others.
      expect(codes).toEqual([202, 202, 202, 202, 202, 202])
    }
    expect(await mailsTo(user.email)).toHaveLength(5)
  })

  test.each([
    ['einer IPv4-Adresse', () => '203.0.113.7'],
    ['einem /56', (i: number) => `2001:db8:a:77${i + 10}::1`],
    ['einem /48', (i: number) => `2001:db8:a:${i + 10}00::1`],
  ])('20 Anfragen aus %s: die eigene aus einem anderen Netz kommt trotzdem an', async (_, address) => {
    const { user } = await createUser(t.app, 'Anna')
    const send = (path: string, email: string, remoteAddress: string) => {
      const payload = path === 'forgot' ? { email } : { email, name: 'X', password: PASSWORD }
      return t.app.inject({ method: 'POST', url: `/api/v1/auth/${path}`, payload, remoteAddress })
    }
    for (let i = 0; i < 20; i++) expect((await send('forgot', user.email, address(i))).statusCode).toBe(202)
    expect(await mailsTo(user.email)).toHaveLength(5)
    expect((await send('forgot', user.email, '198.51.100.9')).statusCode).toBe(202)
    expect(await mailsTo(user.email)).toHaveLength(6)
    const token = await latestToken(user.email)
    expect((await post('reset', { token, password: 'neues passwort' })).statusCode).toBe(204)
  })

  test('beim Registrieren ebenso; über alle Netze gehen höchstens 10 Mails pro Stunde an eine Adresse', async () => {
    const email = newEmail()
    const from = async (remoteAddress: string, count: number) => {
      const payload = { email, name: 'X', password: PASSWORD }
      const codes = []
      for (let i = 0; i < count; i++) {
        codes.push((await t.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload, remoteAddress })).statusCode)
      }
      return codes
    }
    expect(await from('192.0.2.7', 6)).toEqual([...Array(5).fill(202), 429])
    expect(await from('192.0.2.8', 4)).toEqual(Array(4).fill(202))
    expect(await from('192.0.2.9', 2)).toEqual([202, 429])
    // A reset does not suffer from registrations that somebody else has sent.
    expect((await post('forgot', { email })).statusCode).toBe(202)
    expect(await mailsTo(email)).toHaveLength(11)
  })

  test('höchstens 20 Mails pro Stunde von einer IP-Adresse', async () => {
    const results = await Promise.all(Array.from({ length: 21 }, () => post('forgot', { email: newEmail() })))
    expect(results.filter((r) => r.statusCode === 429)).toHaveLength(1)
  })
})

test('eine IP-Adresse verbraucht höchstens einen Fünftel des Tageslimits an Mails; 0 schaltet das aus', async () => {
  const accepted = async (count: number) => {
    const results = await Promise.all(Array.from({ length: count }, () => post('forgot', { email: newEmail() })))
    return results.filter((r) => r.statusCode === 202).length
  }
  expect(await accepted(20)).toBe(20)
  later(HOUR)
  expect(await accepted(20)).toBe(20)
  later(2 * HOUR)
  expect(await accepted(5)).toBe(0)
  later(DAY)
  expect(await accepted(5)).toBe(5)

  t.config.LIMIT_EMAILS_PER_DAY = 0
  onTestFinished(() => void (t.config.LIMIT_EMAILS_PER_DAY = 200))
  for (let hour = 1; hour <= 3; hour++) {
    later(DAY + hour * HOUR)
    expect(await accepted(20)).toBe(20)
  }
})

describe('Mailkontingent des Servers', () => {
  const setUp = async (LIMIT_EMAILS_PER_DAY: number) => {
    const own = await createTestApp({ now: START, env: { LIMIT_EMAILS_PER_DAY } })
    onTestFinished(() => own.close())
    const send = (path: string, email: string, remoteAddress: string) => {
      const payload = path === 'register' ? { email, name: 'X', password: PASSWORD } : { email }
      return own.app.inject({ method: 'POST', url: `/api/v1/auth/${path}`, payload, remoteAddress })
    }
    const deliver = async () => {
      const sent: Mail[] = []
      await sendPendingMails({ ...own, mailer: async (mail) => void sent.push(mail) })
      return sent
    }
    return { ...own, send, deliver }
  }
  const accepted = (results: { statusCode: number }[]) => results.filter((r) => r.statusCode === 202).length

  test('ein IPv6-Anschluss (/56) zählt wie eine Adresse, ein /48 wie zwei', async () => {
    const own = await setUp(100)
    const from = (address: (i: number) => string, count: number) =>
      Promise.all(Array.from({ length: count }, (_, i) => own.send('forgot', newEmail(), address(i))))
    // The last two digits of the fourth group are the networks of one connection.
    expect(accepted(await from((i) => `2001:db8:1:7${(i + 16).toString(16)}::1`, 25))).toBe(20)
    expect(accepted(await from((i) => `2001:db8:1:${(i + 16).toString(16)}00::1`, 25))).toBe(20)
    expect(accepted(await from(() => '2001:db8:2::1', 1))).toBe(1)
  })

  test('vier bestätigte Konten verbrauchen nicht das Kontingent aller', async () => {
    const own = await setUp(200)
    const people = await Promise.all(Array.from({ length: 5 }, () => createUser(own.app, 'Ben')))
    const [other, ...targets] = people.map(({ user }) => user.email)
    // Five addresses of the client, 40 requests each, spread over the day so that no hourly limit applies.
    for (let i = 0; i < 200; i++) {
      own.setNow(new Date(START.getTime() + Math.floor(i / 20) * HOUR))
      expect((await own.send('forgot', targets[i % 4]!, `203.0.113.${i % 5}`)).statusCode).toBe(202)
      if (i % 20 === 19) await own.deliver()
    }
    expect(await own.db.$count(emailOutbox)).toBe(40)
    await own.send('forgot', other!, '198.51.100.1')
    expect((await own.deliver()).map((mail) => mail.to)).toEqual([other])
    own.setNow(new Date(START.getTime() + 34 * HOUR))
    await own.send('forgot', targets[0]!, '198.51.100.1')
    expect(await own.deliver()).toHaveLength(1)
  }, 120_000)

  test('kam heute schon die fünfte Reset-Mail, gilt ihr Link weiter, auch wenn weitere Anfragen nichts schicken', async () => {
    const { user } = await createUser(t.app, 'Anna')
    for (let i = 0; i < 5; i++) {
      later(2 * i * HOUR)
      await post('forgot', { email: user.email })
    }
    const token = await latestToken(user.email)
    later(8 * HOUR + 30 * MINUTE)
    for (let i = 0; i < 3; i++) expect((await post('forgot', { email: user.email })).statusCode).toBe(202)
    expect(await mailsTo(user.email)).toHaveLength(5)
    expect((await post('reset', { token, password: 'neues passwort' })).statusCode).toBe(204)
  })

  test('Registrierungen brauchen höchstens die Hälfte, Bestätigte erhalten ihre Mail trotzdem zuerst', async () => {
    const own = await setUp(20)
    const { user } = await createUser(own.app, 'Ben')
    const { user: known } = await createUser(own.app, 'Caro')
    const results = []
    for (let i = 0; i < 12; i++) results.push(await own.send('register', newEmail(), `203.0.113.${i}`))
    expect(accepted(results)).toBe(10)
    // Known or not makes no difference.
    const [a, b] = [await own.send('register', known.email, '192.0.2.1'), await own.send('register', newEmail(), '192.0.2.2')]
    expect([a.statusCode, a.body]).toEqual([429, b.body])
    expect((await own.send('forgot', user.email, '192.0.2.3')).statusCode).toBe(202)
    const sent = await own.deliver()
    expect(sent[0]?.to).toBe(user.email)
    expect(sent).toHaveLength(11)
  })

  test('auch der Reset nie bestätigter Konten zählt zu den Registrierungen', async () => {
    const own = await setUp(10)
    const emails = Array.from({ length: 3 }, newEmail)
    for (const [i, email] of emails.entries()) await own.send('register', email, `203.0.113.${i}`)
    for (let i = 0; i < 6; i++) {
      expect((await own.send('forgot', emails[i % 3]!, `198.51.100.${i}`)).statusCode).toBe(202)
    }
    expect(await own.db.$count(emailOutbox)).toBe(5)
  })

  test('es wartet höchstens ein Tagesbedarf, und die Antwort verrät nichts', async () => {
    const own = await setUp(3)
    const people = await Promise.all(Array.from({ length: 4 }, () => createUser(own.app, 'Ben')))
    for (const [i, { user }] of people.entries()) {
      expect((await own.send('forgot', user.email, `203.0.113.${i}`)).statusCode).toBe(202)
    }
    expect((await own.send('forgot', newEmail(), '203.0.113.9')).statusCode).toBe(202)
    expect(await own.db.$count(emailOutbox)).toBe(3)
    // Newcomers wait behind them, so their mail would not go out today.
    expect((await own.send('register', newEmail(), '203.0.113.10')).statusCode).toBe(429)
  })

  test('Mails mit abgelaufenem Link gehen nicht mehr hinaus', async () => {
    const own = await setUp(0)
    const { user } = await createUser(own.app, 'Ben')
    await own.send('forgot', user.email, '203.0.113.1')
    const stranger = newEmail()
    await own.send('register', stranger, '203.0.113.1')
    own.setNow(new Date(START.getTime() + HOUR))
    expect((await own.deliver()).map((mail) => mail.to)).toEqual([stranger])
    await own.send('register', newEmail(), '203.0.113.1')
    own.setNow(new Date(START.getTime() + 26 * HOUR))
    expect(await own.deliver()).toEqual([])
    expect(await own.db.$count(emailOutbox, isNotNull(emailOutbox.text))).toBe(0)
  })
})

test('TRUST_PROXY entscheidet, ob X-Forwarded-For zählt; vorangestellte Adressen helfen nicht', async () => {
  const attempt = (app: typeof t.app, forwarded: string) =>
    post('login', { email: newEmail(), password: 'x' }, { 'x-forwarded-for': forwarded }, app)
  const proxied = await createTestApp({ now: START, env: { TRUST_PROXY: 1 } })
  onTestFinished(() => proxied.close())
  await Promise.all(Array.from({ length: 50 }, (_, i) => attempt(proxied.app, `192.0.2.${i}, 203.0.113.9`)))
  expect((await attempt(proxied.app, '192.0.2.77, 203.0.113.9')).statusCode).toBe(429)
  expect((await attempt(proxied.app, '203.0.113.9, 203.0.113.10')).statusCode).toBe(401)
})

test('deleteExpired räumt Mails, nie bestätigte Konten und alte Einladungen auf', async () => {
  const own = await createTestApp({ now: START })
  onTestFinished(() => own.close())
  const at = (days: number) => own.setNow(new Date(START.getTime() + days * DAY))
  const { householdId } = await createHousehold(own.app, ['Anna'])
  await own.db.delete(invites)
  const row = { to: 'x@example.com', priority: 'account' as const, createdAt: START }
  await own.db.insert(emailOutbox).values([
    { ...row, subject: 'aufgegeben', text: 'geheim', attempts: 8, lockedUntil: new Date(START.getTime() + MINUTE) },
    { ...row, subject: 'offen', text: 'bleibt', attempts: 7 },
    { ...row, subject: 'verschickt', sentAt: START },
  ])
  const mails = async () => {
    const rows = await own.db.select().from(emailOutbox).where(eq(emailOutbox.to, row.to))
    return Object.fromEntries(rows.map((mail) => [mail.subject, mail.text]))
  }
  await deleteExpired(own)
  expect(await mails()).toEqual({ aufgegeben: 'geheim', offen: 'bleibt', verschickt: null })

  const invite = { householdId, expiresAt: new Date(START.getTime() + 7 * DAY) }
  await own.db.insert(invites).values([
    { ...invite, code: 'abgelaufen' },
    { ...invite, code: 'widerrufen', revokedAt: START },
  ])
  const codes = async () => (await own.db.select().from(invites)).map((found) => found.code).sort()
  const people = async () => (await own.db.select().from(users)).map((user) => user.name).sort()
  const register = (name: string) =>
    post('register', { email: `${name}@example.com`, name, password: PASSWORD }, {}, own.app)
  await register('Nie')
  await register('Wieder')
  at(6.5)
  await register('Wieder')
  await deleteExpired(own)
  expect(await mails()).toEqual({ aufgegeben: null, offen: 'bleibt', verschickt: null })
  expect(await people()).toEqual(['Anna', 'Nie', 'Wieder'])
  at(7)
  await deleteExpired(own)
  // Whoever has just registered again still has an open link.
  expect(await people()).toEqual(['Anna', 'Wieder'])
  at(8)
  await deleteExpired(own)
  expect(await people()).toEqual(['Anna'])

  at(29.9)
  await deleteExpired(own)
  expect([Object.keys(await mails()).length, await codes()]).toEqual([3, ['abgelaufen', 'widerrufen']])
  at(30)
  await deleteExpired(own)
  expect([await mails(), await codes()]).toEqual([{ offen: 'bleibt' }, ['abgelaufen']])
  at(37)
  await deleteExpired(own)
  expect(await codes()).toEqual([])
})

test('deleteExpired räumt nur Abgelaufenes auf', async () => {
  const own = await createTestApp({ now: START })
  onTestFinished(() => own.close())
  const { user } = await createUser(own.app, 'Anna')
  await post('forgot', { email: user.email }, {}, own.app)
  const counts = () =>
    Promise.all([sessions, emailTokens, throttles].map((table) => own.db.$count(table)))
  expect(await counts()).toEqual([1, 1, 4])

  await deleteExpired(own)
  expect(await counts()).toEqual([1, 1, 4])
  own.setNow(new Date(START.getTime() + HOUR))
  await deleteExpired(own)
  expect(await counts()).toEqual([1, 0, 3]) // The attempts per day are still needed.
  own.setNow(new Date(START.getTime() + 90 * DAY))
  await deleteExpired(own)
  expect(await counts()).toEqual([0, 0, 0])
  expect(await own.db.$count(users, eq(users.id, user.id))).toBe(1)
})
