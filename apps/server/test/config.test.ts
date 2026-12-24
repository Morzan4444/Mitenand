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
    TRUST_PROXY: 0,
    LIMIT_RECEIPT_MB_PER_HOUSEHOLD: 250,
    LIMIT_MEMBERS: 15,
    LIMIT_HOUSEHOLDS_PER_USER: 5,
    LIMIT_HOUSEHOLDS_TOTAL: 500,
    LIMIT_EMAILS_PER_DAY: 200,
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
  ['LIMIT_EMAILS_PER_DAY', '1.5'],
  ['LIMIT_HOUSEHOLDS_TOTAL', 'viele'],
  ['REGISTRATION_ENABLED', 'vielleicht'],
  ['TRUST_PROXY', 'vielleicht'],
  ['TRUST_PROXY', '-1'],
  ['SMTP_URL', 'https://mail.example.com'],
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

const production = {
  DATABASE_URL,
  NODE_ENV: 'production',
  PUBLIC_URL: 'https://wg.example.com',
  SMTP_URL: 'smtps://user:pass@mail.example.com',
  MAIL_FROM: 'WG-App <wg@example.com>',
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
