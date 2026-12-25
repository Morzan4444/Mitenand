import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { eq, sql } from 'drizzle-orm'
import { buildApp } from '../src/app.js'
import { requireUser } from '../src/auth/sessions.js'
import { createDb, REQUEST_TIMEOUTS } from '../src/db/client.js'
import { households } from '../src/db/schema.js'
import { slotTimes } from '../src/operations/slots.js'
import { createHousehold, createTestApp, createUser } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>
/** Requests that are inside the handler right now, and how many ever were. */
let inside = 0
let started = 0
let gate = Promise.withResolvers<void>()

beforeAll(async () => {
  t = await createTestApp()
  const work = async () => {
    inside++
    started++
    await gate.promise
    inside--
    return { ok: true }
  }
  t.app.get('/work', async (req) => {
    await requireUser(req)
    // Asking twice within one request must not take a second place.
    await requireUser(req)
    return work()
  })
  t.app.post('/work', { onRequest: async (req) => void (await requireUser(req)) }, work)
  // After an abort, Fastify never sends an answer without content, and so skips the hooks of sending.
  t.app.get('/nothing', async (req) => {
    await requireUser(req)
    await sleep(100)
  })
  t.app.get('/fails', async (req) => {
    await requireUser(req)
    throw new Error('x')
  })
  await t.app.listen({ port: 0, host: '127.0.0.1' })
})
afterAll(async () => {
  await t?.close()
})
const times = { ...slotTimes }
beforeEach(() => {
  inside = started = 0
  gate = Promise.withResolvers()
  Object.assign(slotTimes, times)
})

type Headers = Record<string, string>
const get = (headers: Headers, url = '/work') => t.app.inject({ url, headers })
const many = <T>(count: number, fn: () => PromiseLike<T>) => Array.from({ length: count }, () => Promise.resolve(fn()))
const statuses = async (sent: Promise<{ statusCode: number }>[]) => (await Promise.all(sent)).map((r) => r.statusCode)

function open(headers: Headers, method = 'GET', path = '/work') {
  const req = httpRequest({ port: (t.app.server.address() as AddressInfo).port, path, method, headers })
  req.on('error', () => {})
  return req
}

test('höchstens drei Anfragen eines Kontos laufen gleichzeitig, die übrigen warten kurz', async () => {
  const { headers } = await createUser(t.app, 'Anna')
  const { headers: ben } = await createUser(t.app, 'Ben')
  const sent = many(30, () => get(headers))
  await vi.waitFor(() => expect(inside).toBe(3))
  await sleep(100)
  expect(inside).toBe(3)
  // Somebody else does not wait for Anna.
  const other = get(ben)
  void other.then(() => {})
  await vi.waitFor(() => expect(inside).toBe(4))
  gate.resolve()
  expect(await statuses(sent)).toEqual(Array(30).fill(200))
  expect((await other).statusCode).toBe(200)
})

test('wer zu lange wartet oder zu viele schickt, erhält 429; danach geht es wieder', async () => {
  slotTimes.wait = 200
  const { headers } = await createUser(t.app, 'Anna')
  const running = many(3, () => get(headers))
  await vi.waitFor(() => expect(inside).toBe(3))
  const late = await get(headers)
  expect([late.statusCode, late.json().error.code]).toEqual([429, 'TOO_MANY_REQUESTS'])
  slotTimes.wait = 10_000
  const waiting = many(101, () => get(headers))
  expect((await Promise.race(waiting)).statusCode).toBe(429)
  gate.resolve()
  expect(await statuses(running)).toEqual([200, 200, 200])
  expect((await statuses(waiting)).filter((status) => status === 200)).toHaveLength(100)
  expect((await get(headers)).statusCode).toBe(200)
})

test('auch Fehler geben den Platz frei', async () => {
  slotTimes.wait = 500
  const { headers } = await createUser(t.app, 'Anna')
  expect(await statuses(many(10, () => get(headers, '/fails')))).toEqual(Array(10).fill(500))
  gate.resolve()
  expect((await get(headers)).statusCode).toBe(200)
})

test('wer abbricht, bekommt nicht früher einen Platz, und wartende Abgebrochene laufen gar nicht erst', async () => {
  const { headers } = await createUser(t.app, 'Anna')
  const first = many(3, async () => open(headers).end())
  await vi.waitFor(() => expect(inside).toBe(3))
  const second = [open(headers).end(), open(headers).end()]
  await sleep(100)
  for (const req of [...(await Promise.all(first)), ...second]) req.destroy()
  const third = get(headers)
  void third.then(() => {})
  await sleep(200)
  expect(started).toBe(3)
  gate.resolve()
  expect((await third).statusCode).toBe(200)
  expect(started).toBe(4)
})

test.each(['Empfang', 'einer leeren Antwort'])('Abbruch bei %s: es bleibt kein Platz besetzt', async (moment) => {
  slotTimes.afterClose = 50
  slotTimes.wait = 1000
  const { headers } = await createUser(t.app, 'Anna')
  for (let i = 0; i < 4; i++) {
    const body = { ...headers, 'content-type': 'application/json', 'content-length': '100' }
    const req = moment === 'Empfang' ? open(body, 'POST') : open(headers, 'GET', '/nothing').end()
    if (moment === 'Empfang') req.write('{')
    await sleep(50)
    const closed = new Promise((resolve) => req.on('close', resolve))
    req.destroy()
    await closed
  }
  gate.resolve()
  expect((await get(headers)).statusCode).toBe(200)
  expect(started).toBe(1)
})

describe('Wartezeiten in der Datenbank', () => {
  const setUp = async (timeouts: { lock_timeout: number; statement_timeout: number }) => {
    const db = createDb(t.config.DATABASE_URL, timeouts)
    const app = await buildApp({ config: t.config, db, now: t.now, bus: t.bus })
    app.get('/slow', async () => void (await db.execute(sql`select pg_sleep(5)`)))
    onTestFinished(async () => {
      await app.close()
      await db.$client.end()
    })
    return { app, db }
  }

  test('eine gesperrte WG gibt einen klaren Fehler, der sich wiederholen lässt', async () => {
    const { app } = await setUp({ lock_timeout: 100, statement_timeout: 5000 })
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const url = `/api/v1/households/${householdId}`
    const rename = () => app.inject({ method: 'PATCH', url, headers: members.Anna.headers, payload: { name: 'Neu' } })
    await t.db.transaction(async (tx) => {
      await tx.select().from(households).where(eq(households.id, householdId)).for('update')
      const res = await rename()
      expect([res.statusCode, res.json().error.code]).toEqual([503, 'SERVER_BUSY'])
      expect(res.headers['retry-after']).toMatch(/^\d+$/)
    })
    expect((await rename()).statusCode).toBe(200)
  })

  test('zu lange Abfragen brechen ab', async () => {
    const { app } = await setUp({ lock_timeout: 100, statement_timeout: 100 })
    const res = await app.inject('/slow')
    expect([res.statusCode, res.json().error.code]).toEqual([503, 'SERVER_BUSY'])
  })

  test('sie gelten für Anfragen, nicht für Aufgaben und Migrationen', async () => {
    const show = async (db: typeof t.db) => {
      const { rows } = await db.execute(sql`
        select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement`)
      return rows[0]
    }
    expect(await show((await setUp(REQUEST_TIMEOUTS)).db)).toEqual({ lock: '5s', statement: '15s' })
    expect(await show(t.db)).toEqual({ lock: '0', statement: '0' })
  })
})
