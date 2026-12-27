import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises'
import { eq, sql } from 'drizzle-orm'
import { buildApp } from '../src/app.js'
import { publicUser } from '../src/auth/sessions.js'
import { emailOutbox, households, memberships, sessions, users } from '../src/db/schema.js'
import { withHousehold } from '../src/households/access.js'
import { announce, busTimes, createBus, type Change } from '../src/live/bus.js'
import { liveLimits, liveTimes } from '../src/live/routes.js'
import { DAY } from '../src/units.js'
import { createHousehold, createTestApp, createUser, TEST_PASSWORD } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>
/** How many streams the server listens for, and what each of them would be told. */
const listeners = new Set<(change: Change) => void>()

beforeAll(async () => {
  t = await createTestApp()
  const { subscribe } = t.bus
  t.bus.subscribe = (householdId, listener) => {
    const unsubscribe = subscribe(householdId, listener)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      unsubscribe()
    }
  }
  await t.bus.start()
  await t.app.listen({ port: 0, host: '127.0.0.1' })
})
afterAll(async () => {
  await t?.close()
})
const defaults = { times: { ...liveTimes }, limits: { ...liveLimits }, bus: { ...busTimes } }
const closing = new Set<AbortController>()
beforeEach(() => {
  Object.assign(liveTimes, defaults.times)
  Object.assign(liveLimits, defaults.limits)
  Object.assign(busTimes, defaults.bus)
})
afterEach(async () => {
  for (const controller of closing) controller.abort()
  closing.clear()
  await vi.waitFor(() => expect(listeners.size).toBe(0))
})

type Headers = Record<string, string>
const portOf = (app = t.app) => (app.server.address() as AddressInfo).port
const pathOf = (householdId: string) => `/api/v1/households/${householdId}/events`

/** Opens the stream like a browser and keeps what arrives. */
async function listen(householdId: string, headers: Headers, app = t.app) {
  const controller = new AbortController()
  closing.add(controller)
  const { signal } = controller
  const res = await fetch(`http://127.0.0.1:${portOf(app)}${pathOf(householdId)}`, { headers, signal })
  const stream = {
    res,
    text: '',
    isOpen: true,
    /** Each as its name and data, for example "change shopping". */
    events: () => [...stream.text.matchAll(/^event: (.*)\ndata: (.*)\n\n/gm)].map(([, name, data]) => `${name} ${data}`),
  }
  const read = async () => {
    const decoder = new TextDecoder()
    for await (const chunk of res.body!) stream.text += decoder.decode(chunk, { stream: true })
  }
  void read()
    .catch(() => {})
    .finally(() => (stream.isOpen = false))
  return stream
}

const add = (householdId: string, headers: Headers, name = 'Milch') =>
  t.app.inject({
    method: 'POST',
    url: `/api/v1/households/${householdId}/shopping`,
    headers,
    payload: { id: randomUUID(), name },
  })

describe('Meldungen', () => {
  test('Anna erfährt innert einer Sekunde, dass Ben etwas eingetragen hat, aber nicht was', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const anna = await listen(householdId, members.Anna.headers)
    expect(anna.res.status).toBe(200)
    expect(Object.fromEntries(anna.res.headers)).toMatchObject({
      'content-type': 'text/event-stream',
      'x-accel-buffering': 'no',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': expect.any(String),
    })
    expect((await add(householdId, members.Ben.headers, 'Geheimnis')).statusCode).toBe(201)
    await vi.waitFor(() => expect(anna.events()).toEqual(['change shopping']), { timeout: 1000 })
    expect(anna.text).not.toContain('Geheimnis')
  })

  test('jede Änderung an der Einkaufsliste wird gemeldet, eine Anfrage ohne Wirkung nicht', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { headers } = members.Anna
    const anna = await listen(householdId, headers)
    const id = randomUUID()
    const url = `/api/v1/households/${householdId}/shopping`
    const send = async (method: 'POST' | 'PATCH', path: string, payload: object) =>
      expect((await t.app.inject({ method, url: url + path, headers, payload })).statusCode).toBeLessThan(300)
    const steps = [
      () => send('POST', '', { id, name: 'Milch' }),
      () => send('PATCH', `/${id}`, { checked: true }),
      () => send('PATCH', `/${id}`, { name: 'Hafermilch' }),
      () => send('PATCH', `/${id}`, { quantity: '2 l' }),
      () => send('PATCH', `/${id}`, { name: 'Hafermilch', quantity: null, checked: true }),
      () => send('POST', '/remove', { ids: [id] }),
    ]
    for (const [i, step] of steps.entries()) {
      await step()
      await vi.waitFor(() => expect(anna.events()).toHaveLength(i + 1))
      await step()
    }
    // Messages keep their order, so one from a repetition would arrive before this one.
    await withHousehold(t, { householdId, userId: members.Anna.userId }, (tx) => announce(tx, 'tasks'))
    await vi.waitFor(() => expect(anna.events()).toContain('change tasks'))
    expect(anna.events()).toEqual([...Array(6).fill('change shopping'), 'change tasks'])
  })

  test('jede Änderung an den Aufgaben wird gemeldet, eine Anfrage ohne Wirkung nicht', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { headers } = members.Anna
    const anna = await listen(householdId, headers)
    const id = randomUUID()
    const url = `/api/v1/households/${householdId}/tasks`
    const send = async (method: 'POST' | 'PUT' | 'DELETE', path: string, payload?: object) =>
      (await t.app.inject({ method, url: url + path, headers, ...(payload && { payload }) })).statusCode
    const content = { title: 'Bad putzen', note: '', assigneeId: null, dueOn: null }
    // The answers to the first request and to its repetition.
    const steps = [
      { step: () => send('POST', '', { id, title: 'Putzen' }), answers: [201, 200] },
      { step: () => send('PUT', `/${id}`, { ...content, version: 1 }), answers: [200, 200] },
      { step: () => send('PUT', `/${id}/done`, { done: true }), answers: [200, 200] },
      { step: () => send('PUT', `/${id}/done`, { done: false }), answers: [200, 200] },
      { step: () => send('DELETE', `/${id}`), answers: [204, 404] },
    ]
    for (const [i, { step, answers }] of steps.entries()) {
      const first = await step()
      await vi.waitFor(() => expect(anna.events()).toHaveLength(i + 1))
      expect([first, await step()]).toEqual(answers)
    }
    // Messages keep their order, so one from a repetition would arrive before this one.
    await add(householdId, headers)
    await vi.waitFor(() => expect(anna.events()).toContain('change shopping'))
    expect(anna.events()).toEqual([...Array(5).fill('change tasks'), 'change shopping'])
  })

  test('eine andere WG erfährt nichts', async () => {
    const own = await createHousehold(t.app, ['Anna'])
    const other = await createHousehold(t.app, ['Caro'])
    const anna = await listen(own.householdId, own.members.Anna.headers)
    const caro = await listen(other.householdId, other.members.Caro.headers)
    await add(own.householdId, own.members.Anna.headers)
    await vi.waitFor(() => expect(anna.events()).toHaveLength(1))
    await add(other.householdId, other.members.Caro.headers)
    await vi.waitFor(() => expect(caro.events()).toHaveLength(1))
    await sleep(50)
    expect([anna.events().length, caro.events().length]).toEqual([1, 1])
  })

  test('nach einem abgelehnten Schreiben kommt nichts', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const anna = await listen(householdId, members.Anna.headers)
    const failing = withHousehold(t, { householdId, userId: members.Anna.userId, lock: true }, async (tx) => {
      await announce(tx, 'tasks')
      throw new Error('rolled back')
    })
    await expect(failing).rejects.toThrow('rolled back')
    await add(householdId, members.Anna.headers)
    await vi.waitFor(() => expect(anna.events()).toEqual(['change shopping']))
  })

  test('eine Kommentarzeile hält die Verbindung wach', async () => {
    liveTimes.keepAlive = 30
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const anna = await listen(householdId, members.Anna.headers)
    await vi.waitFor(() => expect(anna.text.match(/^:\n\n/gm)?.length).toBeGreaterThan(3))
    expect(anna.events()).toEqual([])
  })
})

describe('Zugang', () => {
  test('Fremde 404, Ausgezogene 403, ohne Anmeldung 401', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    await moveOut(members.Ben.membershipId)
    const stranger = await createUser(t.app, 'Fremde')
    const status = async (headers: Headers) => (await listen(householdId, headers)).res.status
    expect(await status(stranger.headers)).toBe(404)
    expect(await status(members.Ben.headers)).toBe(403)
    expect(await status({})).toBe(401)
    // Would open a stream that nobody reads.
    const head = await t.app.inject({ method: 'HEAD', url: pathOf(householdId), headers: members.Anna.headers })
    expect(head.statusCode).toBe(404)
    expect(listeners.size).toBe(0)
  })

  test('eine Seite auf einer anderen Subdomain kann keine Verbindung öffnen und so keine verdrängen', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const status = async (site?: string) => {
      const { res } = await listen(householdId, { ...members.Anna.headers, ...(site && { 'sec-fetch-site': site }) })
      return res.status
    }
    expect([await status(), await status('same-origin')]).toEqual([200, 200])
    for (const site of ['same-site', 'cross-site', 'none']) expect(await status(site)).toBe(403)
  })

  test('nach dem Abmelden und nach dem Auszug endet die Verbindung bei der nächsten Prüfung', async () => {
    liveTimes.check = 100
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
    const [anna, ben, caro] = await Promise.all(
      [members.Anna, members.Ben, members.Caro].map(({ headers }) => listen(householdId, headers)),
    )
    await sleep(250)
    expect([anna!.isOpen, ben!.isOpen, caro!.isOpen]).toEqual([true, true, true])
    const logout = await t.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: members.Anna.headers })
    expect(logout.statusCode).toBe(204)
    await moveOut(members.Ben.membershipId)
    await vi.waitFor(() => expect([anna!.isOpen, ben!.isOpen]).toEqual([false, false]))
    expect(caro!.isOpen).toBe(true)
    // Whoever has no access any more gets the reason when connecting again.
    expect([anna!.events(), ben!.events()]).toEqual([[], []])
  })

  test('die Prüfung verlängert weder die Sitzung noch zählt sie als Besuch der WG', async () => {
    liveTimes.check = 30
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const anna = await listen(householdId, members.Anna.headers)
    const ofAnna = eq(sessions.userId, members.Anna.userId)
    const soon = new Date(Date.now() + DAY)
    const longAgo = new Date(Date.now() - 100 * DAY)
    await t.db.update(sessions).set({ expiresAt: soon }).where(ofAnna)
    await t.db.update(households).set({ lastActivityAt: longAgo }).where(eq(households.id, householdId))
    await sleep(200)
    const [session] = await t.db.select().from(sessions).where(ofAnna)
    const [household] = await t.db.select().from(households).where(eq(households.id, householdId))
    expect([session!.expiresAt, household!.lastActivityAt]).toEqual([soon, longAgo])
    expect(anna.isOpen).toBe(true)
    await t.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1) }).where(ofAnna)
    await vi.waitFor(() => expect(anna.isOpen).toBe(false))
  })

  test('neues Passwort und gelöschtes Konto beenden die Verbindung ebenso', async () => {
    liveTimes.check = 100
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
    const [anna, ben, caro] = await Promise.all(
      [members.Anna, members.Ben, members.Caro].map(({ headers }) => listen(householdId, headers)),
    )
    const send = async (method: 'POST' | 'DELETE', url: string, payload: object, headers: Headers = {}) => {
      const res = await t.app.inject({ method, url: `/api/v1${url}`, headers, payload })
      expect(res.statusCode).toBeLessThan(300)
    }
    const [user] = await t.db.select(publicUser).from(users).where(eq(users.id, members.Anna.userId))
    const { email } = user!
    await send('POST', '/auth/forgot', { email })
    const [mail] = await t.db.select().from(emailOutbox).where(eq(emailOutbox.to, email))
    const token = /token=([\w-]+)/.exec(mail!.text!)![1]
    expect(anna!.isOpen).toBe(true)
    await send('POST', '/auth/reset', { token, password: 'ganz-neues-passwort' })
    await vi.waitFor(() => expect(anna!.isOpen).toBe(false))
    expect(ben!.isOpen).toBe(true)
    await send('DELETE', '/me', { password: TEST_PASSWORD }, members.Ben.headers)
    await vi.waitFor(() => expect(ben!.isOpen).toBe(false))
    expect(caro!.isOpen).toBe(true)
  })

  test('erst wenn die Prüfung dreimal nacheinander scheitert, endet die Verbindung', async () => {
    liveTimes.check = 50
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const anna = await listen(householdId, members.Anna.headers)
    const original = t.db.transaction.bind(t.db)
    const checks = vi.spyOn(t.db, 'transaction')
    onTestFinished(() => checks.mockRestore())
    const failure = new Error('no connection')
    checks.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
    checks.mockImplementationOnce(original)
    checks.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
    await vi.waitFor(() => expect(checks.mock.calls.length).toBeGreaterThan(5))
    expect(anna.isOpen).toBe(true)

    checks.mockClear()
    checks.mockRejectedValue(failure)
    await vi.waitFor(() => expect(anna.isOpen).toBe(false))
    expect(checks).toHaveBeenCalledTimes(3)
    expect(anna.events()).toEqual([])
  })
})

describe('Grenzen', () => {
  test('die sechste Verbindung beendet die älteste und sagt ihr, dass sie nicht wiederkommen soll', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const ben = await listen(householdId, members.Ben.headers)
    const streams = []
    for (let i = 0; i < 6; i++) streams.push(await listen(householdId, members.Anna.headers))
    const [oldest, ...others] = streams
    await vi.waitFor(() => expect(oldest!.isOpen).toBe(false))
    expect(oldest!.events()).toEqual(['bye replaced'])
    await add(householdId, members.Ben.headers)
    for (const stream of [ben, ...others]) {
      await vi.waitFor(() => expect(stream.events()).toEqual(['change shopping']))
      expect(stream.isOpen).toBe(true)
    }
  })

  test('sind auf dem Server alle Plätze besetzt, kommt 503, ausser für den Ersatz einer eigenen Verbindung', async () => {
    Object.assign(liveLimits, { perAccount: 2, total: 2 })
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const first = await listen(householdId, members.Anna.headers)
    await listen(householdId, members.Anna.headers)
    const refused = await listen(householdId, members.Ben.headers)
    expect(refused.res.status).toBe(503)
    expect(refused.res.headers.get('retry-after')).toMatch(/^\d+$/)
    await vi.waitFor(() => expect(refused.text).toContain('"SERVER_BUSY"'))
    expect((await listen(householdId, members.Anna.headers)).res.status).toBe(200)
    await vi.waitFor(() => expect(first.isOpen).toBe(false))
  })

  test('offene Verbindungen halten andere Anfragen desselben Kontos nicht auf', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { headers } = members.Anna
    for (let i = 0; i < 5; i++) await listen(householdId, headers)
    const url = `/api/v1/households/${householdId}/shopping`
    const answers = await Promise.all(Array.from({ length: 10 }, () => t.app.inject({ url, headers })))
    expect(answers.map((res) => res.statusCode)).toEqual(Array(10).fill(200))
    const { totalCount, idleCount } = t.db.$client
    expect(idleCount).toBe(totalCount)
  })

  test('wer nicht mehr liest, wird getrennt, wer liest, nicht', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
    const ben = await listen(householdId, members.Ben.headers)
    const req = httpRequest({ port: portOf(), path: pathOf(householdId), headers: members.Anna.headers })
    onTestFinished(() => void req.destroy())
    req.on('error', () => {})
    // Without a listener for the data, nothing is read.
    await new Promise((resolve) => req.on('response', resolve).end())
    expect(listeners.size).toBe(2)
    for (let i = 0; i < 5000 && listeners.size === 2; i++) {
      for (let j = 0; j < 100; j++) for (const listener of [...listeners]) listener('shopping')
      await nextTurn()
    }
    expect(listeners.size).toBe(1)
    expect(ben.isOpen).toBe(true)
  })

  test('wer schon beim Verbinden wieder abbricht, verdrängt niemanden und hinterlässt nichts', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { headers } = members.Anna
    const streams = []
    for (let i = 0; i < 5; i++) streams.push(await listen(householdId, headers))
    const req = httpRequest({ port: portOf(), path: pathOf(householdId), headers })
    req.on('error', () => {})
    const checks = vi.spyOn(t.db, 'transaction')
    onTestFinished(() => checks.mockRestore())
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`lock table memberships in access exclusive mode`)
      req.end()
      await vi.waitFor(async () => {
        const { rows } = await t.db.execute(sql`
          select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)
        expect(rows).toHaveLength(1)
      })
      req.destroy()
      await sleep(50)
    })
    // The second one is the check of the request, which goes on without its client.
    await vi.waitFor(() => expect(checks.mock.settledResults[1]?.type).toBe('fulfilled'))
    await sleep(50)
    expect(streams.map((stream) => [stream.isOpen, stream.events()])).toEqual(Array(5).fill([true, []]))
    expect(listeners.size).toBe(5)
  })
})

test('nur diese Route gilt als eine, die der Client beendet', () => {
  const urls = t.routes.filter(({ config }) => config?.endsWithClient).map(({ url }) => url)
  expect(urls).toEqual(['/api/v1/households/:hid/events'])
})

describe('Unterbrüche', () => {
  test('app.close() dauert mit offener Verbindung unter 2 s', async () => {
    const bus = createBus(t.config.DATABASE_URL)
    const app = await buildApp({ config: t.config, db: t.db, now: t.now, bus })
    await app.listen({ port: 0, host: '127.0.0.1' })
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const anna = await listen(householdId, members.Anna.headers, app)
    const start = performance.now()
    await app.close()
    expect(performance.now() - start).toBeLessThan(2000)
    await vi.waitFor(() => expect(anna.isOpen).toBe(false))
  })

  test('nach einem Abbruch der Datenbankverbindung kommt «all», und danach geht es weiter', async () => {
    busTimes.firstRetry = 50
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => log.mockRestore())
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const anna = await listen(householdId, members.Anna.headers)
    const terminate = () =>
      t.db.execute(sql`
        select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and query = 'listen household_changed'`)
    // Twice, because the first time says nothing about the connection that replaces the lost one.
    for (const expected of [1, 2]) {
      expect((await terminate()).rows).toHaveLength(1)
      await vi.waitFor(() => expect(anna.events().filter((event) => event === 'change all')).toHaveLength(expected))
      expect(anna.isOpen).toBe(true)
    }
    await add(householdId, members.Anna.headers)
    await vi.waitFor(() => expect(anna.events()).toEqual(['change all', 'change all', 'change shopping']))
    expect(log).toHaveBeenCalled()
  })

  test('ist die Datenbank nicht erreichbar, wird es in wachsenden Abständen wieder versucht, bis zum Schliessen', async () => {
    Object.assign(busTimes, { firstRetry: 20, maxRetry: 60 })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => log.mockRestore())
    const bus = createBus('postgres://unused@127.0.0.1:1/unused')
    await bus.start()
    expect(log).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(log.mock.calls.length).toBeGreaterThan(4))
    await bus.close()
    const { length } = log.mock.calls
    await sleep(200)
    expect(log).toHaveBeenCalledTimes(length)
  })
})

/** Two days ago, so that access has ended in every time zone. */
async function moveOut(membershipId: string) {
  const date = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10)
  await t.db
    .update(memberships)
    .set({ joinedOn: date(30), leftOn: date(2) })
    .where(eq(memberships.id, membershipId))
}
