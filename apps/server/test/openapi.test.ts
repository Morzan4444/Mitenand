import { createTestApp } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp()
})
afterAll(async () => {
  await t?.close()
})

test('beschreibt alle Routen der Schnittstelle', async () => {
  const res = await t.app.inject('/api/v1/openapi.json')
  expect(res.statusCode).toBe(200)
  const { info, paths } = res.json()
  expect(info.title).toBe('Mitenand')
  const documented = Object.entries<object>(paths).flatMap(([path, operations]) =>
    Object.keys(operations).map((method) => `${method.toUpperCase()} ${path}`),
  )
  const expected = t.routes
    .flatMap(({ method, url }) => [method].flat().map((m) => `${m} ${url.replace(/:(\w+)/g, '{$1}')}`))
    .filter((route) => route.includes(' /api/') && !route.startsWith('HEAD') && !route.endsWith('/openapi.json'))
  expect(documented.sort()).toEqual([...new Set(expected)].sort())
  expect(paths['/api/v1/auth/login'].post.requestBody.content['application/json'].schema.required).toEqual([
    'email',
    'password',
  ])
  const note = paths['/api/v1/households/{hid}/tasks'].post.requestBody.content['application/json'].schema.properties.note
  // JSON Schema expects patterns that are valid with the flag u.
  expect(['a\nb', 'a\u0007b', 'a\rb'].map((text) => new RegExp(note.pattern, 'u').test(text))).toEqual([true, false, false])
})
