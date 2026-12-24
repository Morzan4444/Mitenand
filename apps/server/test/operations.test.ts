import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { Config } from '../src/config.js'
import { deleteExpired } from '../src/auth/service.js'
import { emailOutbox, operatorWarnings, receipts, users } from '../src/db/schema.js'
import { warnOperators } from '../src/operations/limits.js'
import { serveWebApp } from '../src/web.js'
import { createHousehold, createTestApp, createUser } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const MB = 1024 * 1024
const GB = 1024 * MB
const OPERATOR = 'chef@example.com'

async function appWith(env: Partial<Config>) {
  const t = await createTestApp({ now: START, env })
  onTestFinished(() => t.close())
  return t
}
type TestApp = Awaited<ReturnType<typeof appWith>>

async function createOperator(t: TestApp) {
  const { user, headers } = await createUser(t.app, 'Chefin')
  await t.db.update(users).set({ email: OPERATOR }).where(eq(users.id, user.id))
  return { headers, userId: user.id }
}
const stats = (t: TestApp, headers: Record<string, string>) => t.app.inject({ url: '/api/v1/operator/stats', headers })

/** A household with a receipt of this size, without the file. */
async function occupy(t: TestApp, bytes: number) {
  const { householdId, members } = await createHousehold(t.app, ['Anna'])
  const { membershipId, headers } = members.Anna
  const split = { mode: 'equal', memberIds: [membershipId] }
  const payload = { id: randomUUID(), description: 'x', amount: 1, payerId: membershipId, split }
  await t.app.inject({ method: 'POST', url: `/api/v1/households/${householdId}/expenses`, headers, payload })
  const row = { id: randomUUID(), householdId, entryId: payload.id, fileId: randomUUID(), createdBy: membershipId }
  await t.db.insert(receipts).values({ ...row, bytes, createdAt: START })
}
const addSentMails = (t: TestApp, count: number, sentAt = START) =>
  t.db.insert(emailOutbox).values(
    Array.from({ length: count }, () => ({ to: 'x@example.com', subject: 'x', priority: 'account' as const, sentAt })),
  )

describe('Betreiberansicht', () => {
  test('zeigt Zahlen und Grenzen, ab 80 Prozent mit Warnung, aber nichts aus den WGs', async () => {
    const t = await appWith({
      OPERATOR_EMAILS: [OPERATOR],
      LIMIT_HOUSEHOLDS_TOTAL: 5,
      LIMIT_EMAILS_PER_DAY: 10,
      LIMIT_RECEIPT_MB_PER_HOUSEHOLD: 10,
    })
    const { headers } = await createOperator(t)
    for (const mb of [1, 2, 7]) await occupy(t, mb * MB)
    await addSentMails(t, 7)
    await addSentMails(t, 5, new Date(START.getTime() - DAY))
    await t.db.insert(emailOutbox).values({ to: 'x@example.com', subject: 'x', text: 'x', priority: 'account' })
    const res = await stats(t, headers)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      accounts: 4,
      households: { used: 3, limit: 5, warning: false },
      receipts: {
        usedBytes: 10 * MB,
        largestHouseholdBytes: 7 * MB,
        limitPerHouseholdBytes: 10 * MB,
        householdsNearLimit: 0,
        warning: false,
      },
      storage: { used: 10 * MB, limit: 20 * GB, warning: false },
      emailsToday: { used: 7, limit: 10, waiting: 1, warning: false },
    })

    await occupy(t, 8 * MB)
    await addSentMails(t, 1)
    expect((await stats(t, headers)).json()).toMatchObject({
      households: { used: 4, warning: true },
      receipts: { householdsNearLimit: 1, warning: true },
      emailsToday: { used: 8, warning: true },
    })
  })

  test('ausgeschaltete Grenzen warnen nie', async () => {
    const off = {
      LIMIT_HOUSEHOLDS_TOTAL: 0,
      LIMIT_EMAILS_PER_DAY: 0,
      LIMIT_RECEIPT_MB_PER_HOUSEHOLD: 0,
      LIMIT_RECEIPT_GB_TOTAL: 0,
    }
    const t = await appWith({ OPERATOR_EMAILS: [OPERATOR], ...off })
    const { headers } = await createOperator(t)
    await occupy(t, 300 * MB)
    await addSentMails(t, 300)
    expect((await stats(t, headers)).json()).toMatchObject({
      households: { used: 1, limit: null, warning: false },
      receipts: { limitPerHouseholdBytes: null, householdsNearLimit: 0, warning: false },
      storage: { used: 300 * MB, limit: null, warning: false },
      emailsToday: { used: 300, limit: null, warning: false },
    })
    await warnOperators(t)
    expect(await t.db.$count(emailOutbox, eq(emailOutbox.to, OPERATOR))).toBe(0)
  })

  test('andere erhalten 404, auch mit einer unbestätigten Adresse aus der Liste', async () => {
    const t = await appWith({ OPERATOR_EMAILS: [OPERATOR] })
    const { headers } = await createUser(t.app, 'Anna')
    const refused = await stats(t, headers)
    expect([refused.statusCode, refused.json().error.code]).toEqual([404, 'NOT_FOUND'])
    const operator = await createOperator(t)
    expect((await stats(t, operator.headers)).statusCode).toBe(200)
    await t.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, operator.userId))
    expect((await stats(t, operator.headers)).statusCode).toBe(404)
    expect((await stats(t, {})).statusCode).toBe(401)
  })
})

describe('Warnung an die Betreiber', () => {
  test('höchstens eine Mail pro Grenze und Tag, auch bei parallelen Läufen', async () => {
    const OPERATOR_EMAILS = [OPERATOR, 'zwei@example.com']
    const t = await appWith({ OPERATOR_EMAILS, LIMIT_HOUSEHOLDS_TOTAL: 5, LIMIT_EMAILS_PER_DAY: 10 })
    const subjects = async (to = OPERATOR) =>
      (await t.db.select().from(emailOutbox).where(eq(emailOutbox.to, to)).orderBy(emailOutbox.id)).map((m) => m.subject)
    for (let i = 0; i < 3; i++) await createHousehold(t.app, ['Anna'])
    await warnOperators(t)
    expect(await subjects()).toEqual([])
    await createHousehold(t.app, ['Anna'])
    await Promise.all([warnOperators(t), warnOperators(t), warnOperators(t)])
    expect(await subjects()).toEqual([expect.stringContaining('WGs')])
    expect(await subjects('zwei@example.com')).toHaveLength(1)
    await addSentMails(t, 8)
    await warnOperators(t)
    await warnOperators(t)
    expect(await subjects()).toEqual([expect.stringContaining('WGs'), expect.stringContaining('E-Mails')])
    t.setNow(new Date(START.getTime() + DAY))
    await warnOperators(t)
    expect(await subjects()).toHaveLength(3)
  })

  test('deleteExpired vergisst die Tage nach 30 Tagen', async () => {
    const t = await appWith({})
    await t.db.insert(operatorWarnings).values([
      { limitName: 'emails', day: '2026-12-10' },
      { limitName: 'emails', day: '2026-12-11' },
    ])
    await deleteExpired(t)
    expect(await t.db.select().from(operatorWarnings)).toEqual([{ limitName: 'emails', day: '2026-12-11' }])
  })

  test('ab 80 Prozent des ganzen Speicherplatzes', async () => {
    const t = await appWith({
      OPERATOR_EMAILS: [OPERATOR],
      LIMIT_RECEIPT_MB_PER_HOUSEHOLD: 0,
      LIMIT_RECEIPT_GB_TOTAL: 1,
    })
    const { headers } = await createOperator(t)
    const bytes = Math.ceil(0.4 * GB)
    await occupy(t, bytes)
    await warnOperators(t)
    expect(await t.db.$count(emailOutbox)).toBe(0)
    await occupy(t, bytes)
    expect((await stats(t, headers)).json().storage).toEqual({ used: 2 * bytes, limit: GB, warning: true })
    await warnOperators(t)
    await warnOperators(t)
    const mails = await t.db.select().from(emailOutbox)
    expect(mails.map((mail) => mail.text)).toEqual([expect.stringContaining('LIMIT_RECEIPT_GB_TOTAL')])
  })

  test('ohne Betreiber geschieht nichts', async () => {
    const t = await appWith({ LIMIT_HOUSEHOLDS_TOTAL: 1 })
    await createHousehold(t.app, ['Anna'])
    await warnOperators(t)
    expect(await t.db.$count(emailOutbox)).toBe(0)
  })
})

describe('Anfragegrenze', () => {
  const countRefused = async (count: number, send: () => PromiseLike<{ statusCode: number }>) => {
    const results = await Promise.all(Array.from({ length: count }, send))
    return results.filter((res) => res.statusCode === 429).length
  }

  test('300 pro Minute und IP-Adresse, danach 429 bis zur nächsten Minute', async () => {
    const t = await appWith({ LIMIT_REQUESTS_PER_MINUTE: 300 })
    const send = (remoteAddress = '10.0.0.1', url = '/api/v1/me') => t.app.inject({ url, remoteAddress })
    expect(await countRefused(300, () => send())).toBe(0)
    const blocked = await send()
    expect([blocked.statusCode, blocked.json().error.code]).toEqual([429, 'TOO_MANY_REQUESTS'])
    expect(blocked.headers['retry-after']).toBe('60')
    expect((await send('10.0.0.1', '/api/v1/unbekannt')).statusCode).toBe(429)
    expect((await send('10.0.0.1', '/%61pi/v1/me')).statusCode).toBe(429)
    expect((await send('10.0.0.2')).statusCode).toBe(401)
    expect(await countRefused(20, () => send('10.0.0.1', '/healthz'))).toBe(0)
    t.setNow(new Date(START.getTime() + 60_000))
    expect((await send()).statusCode).toBe(401)
  })

  test('mit der Weboberfläche zählen unbekannte API-Adressen, ihre Seiten und Dateien nicht', async () => {
    const t = await appWith({ LIMIT_REQUESTS_PER_MINUTE: 5 })
    const dir = await mkdtemp(join(tmpdir(), 'web-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    await writeFile(join(dir, 'index.html'), 'WG')
    await serveWebApp(t.app, dir)
    for (const url of ['/', '/login', '/index.html', '/apiary']) {
      expect(await countRefused(10, () => t.app.inject(url))).toBe(0)
    }
    expect(await countRefused(6, () => t.app.inject('/api/unbekannt?x=1'))).toBe(1)
    for (const url of ['/api', '/api?x', '/api/v1/unbekannt', '/api/v1/me']) {
      expect((await t.app.inject(url)).statusCode).toBe(429)
    }
    expect((await t.app.inject('/')).statusCode).toBe(200)
  })

  test('Angemeldete zählen pro Konto, über alle Adressen', async () => {
    const t = await appWith({ LIMIT_REQUESTS_PER_MINUTE: 50 })
    const [anna, ben] = [await createUser(t.app, 'Anna'), await createUser(t.app, 'Ben')]
    let host = 0
    const send = (headers: Record<string, string>, remoteAddress = `10.0.1.${++host}`) =>
      t.app.inject({ url: '/api/v1/me', headers, remoteAddress })
    // Only after its first request is a session known.
    await send(anna.headers)
    await send(ben.headers)
    expect(await countRefused(51, () => send(anna.headers))).toBe(1)
    expect((await send(ben.headers)).statusCode).toBe(200)
    // Somebody else at the same address does not block a known session, also in the next minute.
    expect(await countRefused(51, () => send({}, '10.0.2.1'))).toBe(1)
    expect((await send(ben.headers, '10.0.2.1')).statusCode).toBe(200)
    t.setNow(new Date(START.getTime() + 60_000))
    expect(await countRefused(51, () => send({}, '10.0.2.1'))).toBe(1)
    expect((await send(ben.headers, '10.0.2.1')).statusCode).toBe(200)
  })

  test('erfundene Sitzungen zählen zur IP-Adresse', async () => {
    const t = await appWith({ LIMIT_REQUESTS_PER_MINUTE: 10 })
    const send = () => t.app.inject({ url: '/api/v1/me', headers: { authorization: `Bearer ${randomUUID()}` } })
    expect(await countRefused(12, send)).toBe(2)
  })

  test('TRUST_PROXY steuert, ob X-Forwarded-For gilt', async () => {
    for (const [TRUST_PROXY, expected] of [[0, 429], [1, 401]] as const) {
      const t = await appWith({ LIMIT_REQUESTS_PER_MINUTE: 5, TRUST_PROXY })
      const send = (ip: string) => t.app.inject({ url: '/api/v1/me', headers: { 'x-forwarded-for': ip } })
      expect(await countRefused(6, () => send('203.0.113.1'))).toBe(1)
      expect((await send('203.0.113.2')).statusCode).toBe(expected)
    }
  })

  test('0 schaltet sie aus', async () => {
    const t = await appWith({ LIMIT_REQUESTS_PER_MINUTE: 0 })
    expect(await countRefused(400, () => t.app.inject('/api/v1/me'))).toBe(0)
  })
})

test('eine Anfrage muss innert 5 Minuten ganz eintreffen', async () => {
  // Node.js enforces it, but only looks every 30 seconds, which is too slow to wait for here.
  const { server } = (await appWith({})).app
  expect(server.requestTimeout).toBe(5 * 60_000)
  expect(server.headersTimeout).toBeGreaterThan(0)
  expect(server.headersTimeout).toBeLessThanOrEqual(server.requestTimeout)
})
