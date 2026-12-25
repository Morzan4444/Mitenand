import { loadConfig } from '../src/config.js'

const DATABASE_URL = 'postgres://user@db:5432/wgapp'

test('setzt die Standardwerte', () => {
  expect(loadConfig({ DATABASE_URL })).toEqual({
    DATABASE_URL,
    NODE_ENV: 'development',
    PORT: 3000,
    PUBLIC_URL: 'http://localhost:3000',
    UPLOAD_DIR: './uploads',
    WEB_DIR: expect.stringMatching(/\/apps\/web\/dist$/),
    REGISTRATION_ENABLED: true,
    SOURCE_URL: 'https://github.com/Morzan4444/Mitenand',
    TRUST_PROXY: 0,
    LIMIT_RECEIPT_MB_PER_HOUSEHOLD: 250,
    LIMIT_RECEIPT_GB_TOTAL: 20,
    LIMIT_MEMBERS: 15,
    LIMIT_HOUSEHOLDS_PER_USER: 5,
    LIMIT_HOUSEHOLDS_TOTAL: 500,
    LIMIT_HOUSEHOLD_CREATIONS_PER_DAY: 5,
    LIMIT_EMAILS_PER_DAY: 200,
    LIMIT_ENTRIES_PER_HOUSEHOLD: 20_000,
    LIMIT_TEMPLATES_PER_HOUSEHOLD: 100,
    LIMIT_SHOPPING_ITEMS: 300,
    LIMIT_TASKS_PER_HOUSEHOLD: 1000,
    LIMIT_REQUESTS_PER_MINUTE: 300,
    OPERATOR_EMAILS: [],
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
  ['LIMIT_RECEIPT_GB_TOTAL', '-1'],
  ['LIMIT_EMAILS_PER_DAY', '1.5'],
  ['LIMIT_HOUSEHOLDS_TOTAL', 'viele'],
  ['REGISTRATION_ENABLED', 'vielleicht'],
  ['TRUST_PROXY', 'vielleicht'],
  ['TRUST_PROXY', '-1'],
  ['SMTP_URL', 'https://mail.example.com'],
  ...['IMPRINT_URL', 'PRIVACY_URL', 'SOURCE_URL'].flatMap((name) =>
    ['javascript:alert(1)', 'data:text/html,x', 'example.com/impressum', '/impressum'].map((value): [string, string] => [name, value]),
  ),
])('%s=%s wird abgelehnt', (name, value) => {
  expect(() => loadConfig({ DATABASE_URL, [name]: value })).toThrow(new RegExp(name))
})

test('REGISTRATION_ENABLED=false schaltet die Registrierung aus', () => {
  expect(loadConfig({ DATABASE_URL, REGISTRATION_ENABLED: 'false' }).REGISTRATION_ENABLED).toBe(false)
})

test.each([['true', 1], ['false', 0], ['2', 2]])('TRUST_PROXY=%s vertraut %i Proxys', (value, hops) => {
  expect(loadConfig({ DATABASE_URL, TRUST_PROXY: value }).TRUST_PROXY).toBe(hops)
})

test('OPERATOR_EMAILS ist eine Liste, ohne Unterschied zwischen gross und klein', () => {
  const config = loadConfig({ DATABASE_URL, OPERATOR_EMAILS: ' Anna@Example.com, ben@example.com, ' })
  expect(config.OPERATOR_EMAILS).toEqual(['anna@example.com', 'ben@example.com'])
  expect(() => loadConfig({ DATABASE_URL, OPERATOR_EMAILS: 'anna' })).toThrow(/OPERATOR_EMAILS/)
})

test.each([
  ['https://wg.example.com', 'https://wg.example.com'],
  ['https://wg.example.com/', 'https://wg.example.com'],
  ['https://wg.example.com///', 'https://wg.example.com'],
  ['http://WG.example.com:8080/', 'http://wg.example.com:8080'],
  ['https://wg.example.com:443', 'https://wg.example.com'],
])('PUBLIC_URL=%s wird zu %s', (value, expected) => {
  expect(loadConfig({ DATABASE_URL, PUBLIC_URL: value }).PUBLIC_URL).toBe(expected)
})

test.each(['/wg', '//wg/', '/?x=1', '/#oben'])('PUBLIC_URL mit %s am Ende wird mit einer Erklärung abgelehnt', (end) => {
  const load = () => loadConfig({ DATABASE_URL, PUBLIC_URL: `https://wg.example.com${end}` })
  expect(load).toThrow(/PUBLIC_URL: must not contain a path/)
})

test('PUBLIC_URL mit Zugangsdaten wird abgelehnt', () => {
  expect(() => loadConfig({ DATABASE_URL, PUBLIC_URL: 'https://a:b@wg.example.com' })).toThrow(/PUBLIC_URL/)
})

const production = {
  DATABASE_URL,
  NODE_ENV: 'production',
  PUBLIC_URL: 'https://wg.example.com',
  SMTP_URL: 'smtps://user:pass@mail.example.com',
  MAIL_FROM: 'Mitenand <wg@example.com>',
}

test('eine vollständige Konfiguration für Produktion ist gültig', () => {
  expect(loadConfig(production)).toMatchObject(production)
})

test.each(['PUBLIC_URL', 'SMTP_URL', 'MAIL_FROM'])('in Produktion ist %s Pflicht', (name) => {
  expect(() => loadConfig({ ...production, [name]: undefined })).toThrow(new RegExp(name))
})

test('mit SMTP_URL ist MAIL_FROM auch ausserhalb von Produktion Pflicht', () => {
  expect(() => loadConfig({ DATABASE_URL, SMTP_URL: 'smtp://mail.example.com' })).toThrow(/MAIL_FROM/)
})

test('die Fehlermeldung verrät keine Werte', () => {
  expect(() => loadConfig({ DATABASE_URL: 'mysql://user:geheim@db/x' })).toThrow(
    expect.objectContaining({ message: expect.not.stringContaining('geheim') }),
  )
})
