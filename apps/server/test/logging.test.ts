import { Readable } from 'node:stream'
import type { AddressInfo } from 'node:net'
import Fastify from 'fastify'
import { sendNotFound } from '../src/errors.js'
import { logController, loggerOptions } from '../src/logging.js'

test('Einladungscodes erscheinen nicht im Protokoll', async () => {
  const lines: string[] = []
  const app = Fastify({ logger: { ...loggerOptions, stream: { write: (line: string) => void lines.push(line) } } })
  onTestFinished(() => app.close())
  app.setNotFoundHandler((_req, reply) => sendNotFound(reply)) // As in the app: the default one logs the address.
  // The router also decodes escaped letters.
  for (const url of [
    '/api/v1/invites/geheim',
    '/api/v1/invites/geheim/accept?x=1',
    '/invite/geheim',
    '/api/v1/%69nvites/geheim',
    '/register?invite=geheim',
    '/login?x=1&invite=geheim#oben',
    '/login?%69nvit%65=geheim',
    '/register?invite=x%26geheim',
  ]) {
    await app.inject(url)
  }
  await app.inject('/api/v1/households/abc/members')
  const log = lines.join('')
  expect(log).not.toContain('geheim')
  expect(log).toContain('/api/v1/invites/***/accept?x=1')
  expect(log).toContain('/login?x=1&invite=***')
  expect(log).toContain('/api/v1/households/abc/members')
  expect(JSON.parse(lines[0]!).req).toMatchObject({ method: 'GET', remoteAddress: '127.0.0.1' })
})

test('geschlossene Fenster stehen nicht im Protokoll, Fehler und andere abgebrochene Antworten schon', async () => {
  const lines: string[] = []
  const stream = { write: (line: string) => void lines.push(line) }
  const app = Fastify({ logger: { ...loggerOptions, stream }, logController })
  onTestFinished(() => app.close())
  let latest: Readable
  const endless = async () => {
    latest = new Readable({ read() {} })
    latest.push('x')
    return latest
  }
  app.get('/window', { config: { endsWithClient: true } }, endless)
  app.get('/file', endless)
  await app.listen({ port: 0, host: '127.0.0.1' })
  const { port } = app.server.address() as AddressInfo
  const open = async (path: string) => {
    const controller = new AbortController()
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: controller.signal })
    // Fails as soon as the answer is cut off.
    const cut = res.text().catch(() => {})
    return { cut, leave: () => controller.abort() }
  }
  const count = (text: string) => lines.filter((line) => line.includes(text)).length

  const window = await open('/window')
  window.leave()
  await vi.waitFor(() => expect(latest.destroyed).toBe(true))
  const file = await open('/file')
  file.leave()
  await vi.waitFor(() => expect(count('stream closed prematurely')).toBe(1))
  const failing = await open('/window')
  latest!.destroy(new Error('broken'))
  await failing.cut
  await vi.waitFor(() => expect(count('broken')).toBe(1))
  expect(count('stream closed prematurely')).toBe(1)
})
