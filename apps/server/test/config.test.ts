import { loadConfig } from '../src/config.js'

const DATABASE_URL = 'postgres://user@db:5432/wgapp'

test('setzt die Standardwerte', () => {
  expect(loadConfig({ DATABASE_URL })).toEqual({
    DATABASE_URL,
    NODE_ENV: 'development',
    PORT: 3000,
    PUBLIC_URL: 'http://localhost:3000',
    UPLOAD_DIR: './uploads',
    LIMIT_RECEIPT_MB_PER_HOUSEHOLD: 250,
    LIMIT_MEMBERS: 15,
    LIMIT_HOUSEHOLDS_PER_USER: 5,
    LIMIT_HOUSEHOLDS_TOTAL: 500,
    LIMIT_EMAILS_PER_DAY: 200,
  })
})

test('0 schaltet eine Grenze aus', () => {
  expect(loadConfig({ DATABASE_URL, LIMIT_MEMBERS: '0' }).LIMIT_MEMBERS).toBe(0)
})

test('eine leere Variable gilt als nicht gesetzt und schaltet keine Grenze aus', () => {
  const config = loadConfig({ DATABASE_URL, LIMIT_MEMBERS: '', PORT: ' ' })
  expect(config.LIMIT_MEMBERS).toBe(15)
  expect(config.PORT).toBe(3000)
})

test.each([
  ['PORT', '70000'],
  ['PUBLIC_URL', 'localhost'],
  ['NODE_ENV', 'staging'],
  ['LIMIT_MEMBERS', '-1'],
  ['LIMIT_EMAILS_PER_DAY', '1.5'],
  ['LIMIT_HOUSEHOLDS_TOTAL', 'viele'],
])('%s=%s wird abgelehnt', (name, value) => {
  expect(() => loadConfig({ DATABASE_URL, [name]: value })).toThrow(new RegExp(name))
})

test('in Produktion ist PUBLIC_URL Pflicht', () => {
  expect(() => loadConfig({ DATABASE_URL, NODE_ENV: 'production' })).toThrow(/PUBLIC_URL/)
})

test('die Fehlermeldung verrät keine Werte', () => {
  expect(() => loadConfig({ DATABASE_URL: 'mysql://user:geheim@db/x' })).toThrow(
    expect.objectContaining({ message: expect.not.stringContaining('geheim') }),
  )
})
