import { createTestApp } from './helpers.js'

const get = async (env: Parameters<typeof createTestApp>[0]) => {
  const t = await createTestApp(env)
  onTestFinished(() => t.close())
  return t.app.inject({ url: '/api/v1/site' })
}

test('die Adressen der Betreibenden sind ohne Anmeldung lesbar', async () => {
  const [IMPRINT_URL, PRIVACY_URL, SOURCE_URL] = ['imprint', 'privacy', 'source'].map((page) => `https://example.com/${page}`)
  const res = await get({ env: { IMPRINT_URL, PRIVACY_URL, SOURCE_URL: SOURCE_URL! } })
  expect([res.statusCode, res.json()]).toEqual([
    200,
    { imprintUrl: IMPRINT_URL, privacyUrl: PRIVACY_URL, sourceUrl: SOURCE_URL },
  ])
})

test('ohne Einstellung gibt es nur den Quellcode', async () => {
  expect((await get({})).json()).toEqual({
    imprintUrl: null,
    privacyUrl: null,
    sourceUrl: 'https://github.com/Morzan4444/Mitenand',
  })
})
