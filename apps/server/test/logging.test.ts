import Fastify from 'fastify'
import { sendNotFound } from '../src/errors.js'
import { loggerOptions } from '../src/logging.js'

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
