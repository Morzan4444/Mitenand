import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveWebApp } from '../src/web.js'
import { createTestApp, createUser, TEST_PASSWORD } from './helpers.js'

let http: Awaited<ReturnType<typeof createTestApp>>
let https: Awaited<ReturnType<typeof createTestApp>>
let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'headers-'))
  await writeFile(join(dir, 'index.html'), '<title>WG</title>')
  await writeFile(join(dir, 'icon.svg'), '<svg/>')
  http = await createTestApp()
  https = await createTestApp({ env: { PUBLIC_URL: 'https://wg.example.com' } })
  for (const { app } of [http, https]) {
    app.get('/boom', async () => {
      throw new Error('x')
    })
    await serveWebApp(app, dir)
  }
})
afterAll(async () => {
  await http?.close()
  await https?.close()
  await rm(dir, { recursive: true, force: true })
})

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; " +
  "connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

test.each([
  ['/', 200],
  ['/invite/abc', 200],
  ['/icon.svg', 200],
  ['/healthz', 200],
  ['/api/v1/openapi.json', 200],
  ['/api/v1/me', 401],
  ['/api/v1/unbekannt', 404],
  ['/assets/alt.js', 404],
  ['/api/v1/households/x', 401],
  // Answered by Fastify itself, outside of all hooks.
  ['/%', 404],
  [`/api/v1/invites/${'x'.repeat(200)}`, 404],
  ['/boom', 500],
])('%s (%i) hat alle Schutz-Header, HSTS nur mit HTTPS', async (url, status) => {
  for (const { app } of [http, https]) {
    const res = await app.inject(url)
    expect(res.statusCode).toBe(status)
    expect(res.headers).toMatchObject({
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    })
    expect(res.headers['strict-transport-security']).toBe(app === https.app ? 'max-age=31536000' : undefined)
  }
})

test.each(['/api/v1/me', '/api/v1/openapi.json', '/api/v1/unbekannt', '/%', '/boom', '/healthz'])(
  '%s wird nirgends zwischengespeichert',
  async (url) => {
    const { headers } = await createUser(http.app, 'Anna')
    expect((await http.app.inject({ url, headers })).headers['cache-control']).toBe('no-store')
  },
)

test('Abmelden und Konto löschen leeren den Zwischenspeicher des Browsers', async () => {
  const send = async (method: 'POST' | 'DELETE', url: string, payload: object = {}) => {
    const { headers } = await createUser(http.app, 'Anna')
    const res = await http.app.inject({ method, url: `/api/v1${url}`, headers, payload })
    return [res.statusCode, res.headers['clear-site-data']]
  }
  expect(await send('POST', '/auth/logout')).toEqual([204, '"cache"'])
  expect(await send('DELETE', '/me', { password: TEST_PASSWORD })).toEqual([204, '"cache"'])
  expect(await send('DELETE', '/me', { password: 'falsch' })).toEqual([400, undefined])
})
