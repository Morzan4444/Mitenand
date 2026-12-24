import { loadConfig } from '../src/config.js'
import { createTestApp } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp()
})
afterAll(async () => {
  await t?.close()
})

test('healthz prüft die Datenbank', async () => {
  const res = await t.app.inject('/healthz')
  expect(res.statusCode).toBe(200)
  expect(res.json()).toEqual({ status: 'ok' })
})

test('healthz meldet eine nicht erreichbare Datenbank mit 503', async () => {
  const broken = await createTestApp()
  onTestFinished(() => broken.close())
  await broken.db.$client.end()
  const res = await broken.app.inject('/healthz')
  expect(res.statusCode).toBe(503)
  expect(res.json()).toEqual({
    error: { code: 'DATABASE_UNAVAILABLE', message: 'Die Datenbank ist nicht erreichbar.' },
  })
})

test('ungültige Konfiguration bricht ab', () => {
  expect(() => loadConfig({ DATABASE_URL: '' })).toThrow(/DATABASE_URL/)
})
