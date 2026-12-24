import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveWebApp } from '../src/web.js'
import { createTestApp } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>
let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'web-'))
  await mkdir(join(dir, 'assets'))
  await writeFile(join(dir, 'index.html'), '<title>WG</title>')
  await writeFile(join(dir, 'sw.js'), '// worker')
  await writeFile(join(dir, 'assets/index-abc123.js'), '// app')
  t = await createTestApp()
  await serveWebApp(t.app, dir)
})
afterAll(async () => {
  await t?.close()
  await rm(dir, { recursive: true, force: true })
})

const accept = 'text/html'

test.each(['/', '/login', '/invite/abc', '/households/1/money?x=1', '/apiary'])(
  '%s liefert die Weboberfläche, ohne sie zwischenzuspeichern',
  async (url) => {
    const res = await t.app.inject({ url, headers: { accept } })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch('text/html')
    expect(res.headers['cache-control']).toBe('no-cache')
    expect(res.body).toBe('<title>WG</title>')
  },
)

test('Dateien mit Prüfsumme im Namen werden lange zwischengespeichert, der Service Worker nicht', async () => {
  const asset = await t.app.inject('/assets/index-abc123.js')
  expect([asset.body, asset.headers['cache-control']]).toEqual(['// app', 'public, max-age=31536000, immutable'])
  const worker = await t.app.inject('/sw.js')
  expect([worker.body, worker.headers['cache-control']]).toEqual(['// worker', 'no-cache'])
})

test.each([
  ['GET', '/api'],
  ['GET', '/api/v1/unbekannt'],
  ['GET', '/assets/index-alt.js'],
  ['POST', '/login'],
] as const)('%s %s bleibt ein 404 als JSON', async (method, url) => {
  const res = await t.app.inject({ method, url, headers: { accept } })
  expect(res.statusCode).toBe(404)
  expect(res.json().error.code).toBe('NOT_FOUND')
})

test('ohne gebaute Weboberfläche läuft der Server trotzdem', async () => {
  const own = await createTestApp()
  onTestFinished(() => own.close())
  await serveWebApp(own.app, join(dir, 'fehlt'))
  expect((await own.app.inject('/healthz')).statusCode).toBe(200)
  expect((await own.app.inject('/')).statusCode).toBe(404)
})
