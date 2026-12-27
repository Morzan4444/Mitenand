import { randomUUID } from 'node:crypto'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import type { FastifyRequest } from 'fastify'
import { requireUser } from '../src/auth/sessions.js'
import { connectionTimes, undeliveredLimits } from '../src/operations/undelivered.js'
import { MB } from '../src/units.js'
import { createHousehold, createTestApp, createUser } from './helpers.js'

// Answers that nobody reads, over real connections.

/** More than the system takes over for a connection, so that a part always waits in the server. */
const BIG = 'x'.repeat(12 * MB)
const STALLED = 500

let t: Awaited<ReturnType<typeof createTestApp>>
/** Holds back the big answers of accounts. */
let gate = Promise.withResolvers<void>()
let inside = 0
/** Requests to /counted that have reached the app. */
let received = 0
const defaults = { ...undeliveredLimits }

beforeAll(async () => {
  connectionTimes.stalled = STALLED
  t = await createTestApp()
  t.app.get('/big', async (req) => {
    await requireUser(req)
    inside++
    await gate.promise
    return BIG
  })
  t.app.get('/big-for-all', async () => BIG)
  t.app.get('/big-stream', async (_req, reply) => reply.type('text/plain').send(Readable.from(Array(200).fill(Buffer.alloc(64 * 1024)))))
  t.app.get('/broken-stream', async (_req, reply) => {
    const pieces = async function* () {
      yield Buffer.alloc(1024)
      await sleep(20)
      throw new Error('x')
    }
    return reply.type('text/plain').send(Readable.from(pieces()))
  })
  t.app.get('/fails', async () => {
    throw new Error('x')
  })
  t.app.get('/long', async () => {
    await sleep(4 * STALLED)
    return 'done'
  })
  t.app.get('/counted', async () => ++received)
  t.app.post('/upload', async () => 'received')
  await t.app.listen({ port: 0, host: '127.0.0.1' })
})
afterAll(async () => {
  await t?.close()
})

const sockets = new Set<Socket>()
beforeEach(() => void Object.assign(undeliveredLimits, defaults))
afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  sockets.clear()
  await nothingWaits()
})

const waiting = () => [...t.app.undelivered.values()].reduce((sum, bytes) => sum + bytes, 0)
const nothingWaits = () => vi.waitFor(() => expect(Object.fromEntries(t.app.undelivered)).toEqual({}), 5000)

type Headers = Record<string, string>
const dial = () => {
  const socket = connect((t.app.server.address() as AddressInfo).port, '127.0.0.1')
  sockets.add(socket)
  return socket.on('error', () => {})
}
const request = (path: string, headers: Headers = {}, method = 'GET') =>
  [`${method} ${path} HTTP/1.1`, 'host: x', ...Object.entries(headers).map((pair) => pair.join(': ')), '', ''].join('\r\n')

/** Sends the requests over one connection and reads no more than the beginning of the first answer. */
async function open(...requests: string[]) {
  const socket = dial()
  const connection = { socket, status: 0, isOpen: true }
  socket.on('close', () => (connection.isOpen = false))
  socket.once('data', (data) => {
    socket.pause()
    connection.status = Number(data.toString('latin1').slice(9, 12))
  })
  socket.write(requests.join(''))
  await vi.waitFor(() => expect(connection.status > 0 || !connection.isOpen).toBe(true), 5000)
  return connection
}
const get = (path: string, headers: Headers = {}) => t.app.inject({ url: path, headers })

test('wer Antworten nicht liest, erhält 429; andere arbeiten weiter, und nach einer Weile wird getrennt', async () => {
  undeliveredLimits.account = 2 * BIG.length
  const { headers } = await createUser(t.app, 'Eve')
  const { headers: ben } = await createUser(t.app, 'Ben')
  // All at once: those that wait for a place must not pass either.
  const opening = Array.from({ length: 30 }, () => open(request('/big', headers)))
  await vi.waitFor(() => expect(inside).toBe(3))
  await sleep(200)
  gate.resolve()
  const connections = await Promise.all(opening)
  const statuses = connections.map(({ status }) => status)
  expect([...new Set(statuses)].sort()).toEqual([200, 429])
  // Three can run at the same time and know nothing of each other.
  expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(4)
  expect(waiting()).toBeLessThan(5 * BIG.length)
  const refused = await get('/api/v1/me', headers)
  expect([refused.statusCode, refused.json().error.code]).toEqual([429, 'TOO_MANY_REQUESTS'])
  expect((await get('/api/v1/me', ben)).statusCode).toBe(200)

  await vi.waitFor(() => expect(t.app.undelivered.size).toBe(0), 10 * STALLED)
  // The refused ones have been read, and stay open for further requests.
  const stalled = connections.filter(({ status }) => status === 200)
  for (const { socket } of stalled) socket.resume()
  await vi.waitFor(() => expect(stalled.some(({ isOpen }) => isOpen)).toBe(false), 5000)
  expect((await get('/api/v1/me', headers)).statusCode).toBe(200)
})

test('ohne Anmeldung zählt die IP-Adresse; Angemeldete dahinter und die Überwachung merken nichts', async () => {
  undeliveredLimits.ip = BIG.length
  const { headers } = await createUser(t.app, 'Anna')
  await get('/api/v1/me', headers)
  expect((await open(request('/big-for-all'))).status).toBe(200)
  expect((await get('/api/v1/site')).statusCode).toBe(429)
  expect((await get('/healthz')).statusCode).toBe(200)
  expect((await get('/api/v1/me', headers)).statusCode).toBe(200)
  expect((await get('/api/v1/site', headers)).statusCode).toBe(200)
})

test('ohne Anmeldung zählen auch die Anfragen, deren Antwort noch nicht bereit ist', async () => {
  undeliveredLimits.ip = 10 * 64 * 1024
  // As in a burst: all of them arrive before the first answer.
  const connections = await Promise.all(Array.from({ length: 40 }, () => open(request('/long'))))
  expect(connections.filter(({ status }) => status === 200)).toHaveLength(10)
  expect(connections.filter(({ status }) => status === 429)).toHaveLength(30)
})

describe('Die Zählung endet mit jeder Antwort', () => {
  const read = ({ socket }: Awaited<ReturnType<typeof open>>) => socket.resume()
  test.each([
    ['vollständig gelesen', ['/big-for-all'], read],
    ['abgebrochen', ['/big-for-all'], undefined],
    ['als Strom gelesen', ['/big-stream'], read],
    ['als Strom abgebrochen', ['/big-stream'], undefined],
    ['mehrere hintereinander gelesen', ['/big-for-all', '/big-stream', '/api/v1/site'], read],
    ['mehrere hintereinander abgebrochen', ['/big-for-all', '/big-for-all', '/fails', '/api/v1/site'], undefined],
  ])('%s', async (_name, paths, then) => {
    const connection = await open(...paths.map((path) => request(path)))
    // Those behind the first one count as well.
    await vi.waitFor(() => expect(waiting()).toBeGreaterThan(64 * 1024 * (paths.length - 1)))
    if (then) then(connection)
    else connection.socket.destroy()
    await nothingWaits()
  })

  test('mit Fehlern, ohne Inhalt und wenn schon niemand mehr da ist', async () => {
    for (const path of ['/fails', '/broken-stream', '/unbekannt', '/%']) await open(request(path))
    await open(request('/big-for-all', {}, 'HEAD'))
    for (const path of ['/fails', '/api/v1/site']) await get(path)
    const gone = dial()
    await new Promise((resolve) => gone.write(request('/long'), resolve))
    await sleep(50)
    gone.destroy()
    await sleep(5 * STALLED)
    await nothingWaits()
  })

  test('offene Meldungen zählen nicht', async () => {
    const { householdId, members } = await createHousehold(t.app, ['Anna'])
    const { status } = await open(request(`/api/v1/households/${householdId}/events`, members.Anna.headers))
    expect([status, t.app.undelivered.size]).toEqual([200, 0])
  })
})

describe('Viele Anfragen über dieselbe Verbindung', () => {
  const send = (text: string, times: number) => {
    const connection = { socket: dial(), text: '', isOpen: true }
    connection.socket.on('data', (data) => (connection.text += data))
    connection.socket.on('close', () => (connection.isOpen = false))
    connection.socket.write(text.repeat(times))
    return connection
  }

  test.each(['/healthz', '/unbekannt', '/api/v1/site', '/%', '/big-stream', '/counted'])(
    'ohne auf Antworten zu warten: getrennt, bevor sie Arbeit machen (%s)',
    async (path) => {
      received = 0
      const connection = send(request(path), 1000)
      await vi.waitFor(() => expect(connection.isOpen).toBe(false), 3000)
      expect(received).toBe(path === '/counted' ? 4 : 0)
      await nothingWaits()
    },
  )

  // The same holds for requests without a host, but there Node also closes the connection by itself.
  test('auch solche, die Node selbst beantwortet', async () => {
    const connection = send(request('/counted', { expect: 'x' }), 1000)
    await vi.waitFor(() => expect(connection.isOpen).toBe(false), 3000)
  })

  test('wenige miteinander gehen', async () => {
    const connection = send(request('/healthz'), 4)
    await vi.waitFor(() => expect(connection.text.match(/HTTP\/1\.1 200/g)).toHaveLength(4), 3000)
    expect(connection.isOpen).toBe(true)
  })

  test('eine nach der anderen gehen beliebig viele', async () => {
    const socket = dial()
    for (const path of Array(20).fill(['/healthz', '/unbekannt', '/api/v1/site', '/fails']).flat()) {
      const answered = new Promise<Buffer>((resolve) => socket.once('data', resolve))
      socket.write(request(path))
      expect((await answered).toString()).toMatch(/^HTTP/)
    }
    expect(socket.destroyed).toBe(false)
  })
})

test('ist die Verbindung schon weg, gibt es keine IP-Adresse und auch keinen Fehler', () => {
  const gone = { ip: undefined, server: t.app, headers: {}, cookies: {} } as unknown as FastifyRequest
  expect(t.app.clientKey(gone)).toBe('ip:')
})

describe('Langsam ist nicht untätig', () => {
  test('wer langsam liest, erhält alles', async () => {
    const { socket } = await open(request('/big-for-all', { connection: 'close' }))
    let received = 0
    const start = Date.now()
    socket.on('data', (data) => {
      received += data.length
      socket.pause()
      setTimeout(() => socket.resume(), 10)
    })
    socket.resume()
    await new Promise((resolve) => socket.on('close', resolve))
    expect(received).toBeGreaterThan(BIG.length - 128 * 1024)
    expect(Date.now() - start).toBeGreaterThan(2 * STALLED)
  })

  test('was lange dauert, wird fertig, und eine stockende Übertragung zum Server geht weiter', async () => {
    const text = async (send: (socket: Socket) => unknown) => {
      const socket = dial()
      send(socket)
      let answer = ''
      for await (const data of socket) answer += data
      return answer
    }
    const long = text((socket) => socket.write(request('/long', { connection: 'close' })))
    const upload = text(async (socket) => {
      const body = JSON.stringify({ id: randomUUID() })
      const headers = { connection: 'close', 'content-type': 'application/json', 'content-length': `${body.length}` }
      socket.write(request('/upload', headers, 'POST') + body.slice(0, 5))
      await sleep(4 * STALLED)
      socket.write(body.slice(5))
    })
    expect(await long).toMatch(/done$/)
    expect(await upload).toMatch(/received$/)
  })
})
