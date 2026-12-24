import { inspect } from 'node:util'
import { MoneyError } from '@wg-app/money'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { AppError } from '../src/errors.js'
import { createTestApp } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>
let logError: ReturnType<typeof vi.fn>

beforeAll(async () => {
  t = await createTestApp()
  logError = vi.fn()
  t.app.addHook('onRequest', async (req) => {
    req.log.error = logError as typeof req.log.error
  })

  const app = t.app.withTypeProvider<ZodTypeProvider>()
  app.post(
    '/echo',
    { schema: { body: z.object({ name: z.string() }), response: { 200: z.object({ name: z.string() }) } } },
    async (req) => req.body,
  )
  app.get('/conflict', async () => {
    throw new AppError(409, 'LAST_ADMIN', 'Es braucht mindestens eine Admin-Person.')
  })
  app.get('/split', async () => {
    throw new MoneyError('SHARE_SUM_MISMATCH', 'Die Anteile ergeben nicht den Gesamtbetrag.')
  })
  app.get('/unbalanced', async () => {
    throw new MoneyError('UNBALANCED', 'Die Salden ergeben zusammen nicht 0.')
  })
  app.get('/boom', async () => {
    throw new Error('secret connection string')
  })
  app.get('/bad-query', async () => {
    await t.db.execute(sql`select ${'geheimes-token'}::int`)
  })
  app.get('/bad-response', { schema: { response: { 200: z.object({ n: z.number() }) } } }, async () => ({
    n: 'x' as unknown as number,
  }))
})
beforeEach(() => logError.mockClear())
afterAll(async () => {
  await t?.close()
})

test('Zod prüft die Anfrage', async () => {
  const res = await t.app.inject({ method: 'POST', url: '/echo', payload: { name: 1 } })
  expect(res.statusCode).toBe(400)
  expect(res.json()).toEqual({ error: { code: 'VALIDATION_ERROR', message: expect.stringContaining('name') } })
})

test('Zod formt die Antwort', async () => {
  const res = await t.app.inject({ method: 'POST', url: '/echo', payload: { name: 'a', extra: 1 } })
  expect(res.json()).toEqual({ name: 'a' })
})

test('fachliche Fehler behalten Status und Code', async () => {
  const res = await t.app.inject('/conflict')
  expect(res.statusCode).toBe(409)
  expect(res.json()).toEqual({ error: { code: 'LAST_ADMIN', message: 'Es braucht mindestens eine Admin-Person.' } })
})

test('Fehler aus dem Geldpaket ergeben 400 mit ihrem Code', async () => {
  const res = await t.app.inject('/split')
  expect(res.statusCode).toBe(400)
  expect(res.json()).toEqual({
    error: { code: 'SHARE_SUM_MISMATCH', message: 'Die Anteile ergeben nicht den Gesamtbetrag.' },
  })
})

test('kaputtes JSON ergibt 400 in derselben Form', async () => {
  const res = await t.app.inject({
    method: 'POST',
    url: '/echo',
    headers: { 'content-type': 'application/json' },
    payload: '{',
  })
  expect(res.statusCode).toBe(400)
  expect(res.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Ungültige Anfrage.' } })
})

test('unbekannte Route ergibt 404 in derselben Form', async () => {
  const res = await t.app.inject('/nirgendwo')
  expect(res.statusCode).toBe(404)
  expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Nicht gefunden.' } })
})

// Balances that do not add up are our fault, not that of the request.
test.each(['/boom', '/bad-response', '/unbalanced'])('%s ergibt 500 ohne Interna und wird protokolliert', async (url) => {
  const res = await t.app.inject(url)
  expect(res.statusCode).toBe(500)
  expect(res.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Ein unerwarteter Fehler ist aufgetreten.' } })
  expect(logError).toHaveBeenCalledOnce()
})

test('ein Datenbankfehler wird ohne Parameterwerte protokolliert', async () => {
  const res = await t.app.inject('/bad-query')
  expect(res.statusCode).toBe(500)
  expect(logError).toHaveBeenCalledOnce()
  const logged = inspect(logError.mock.calls, { depth: null, showHidden: true })
  expect(logged).toContain('22P02')
  expect(logged).not.toContain('geheimes-token')
})
