import { hasErrorText } from '../src/i18n/de'

const sources = import.meta.glob<string>(['../../server/src/**/*.ts', '../../../packages/money/src/*.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

/** In capitals between quotes, but no code of an error. */
const NO_CODES = [
  ...['CHF', 'EUR', 'USD', 'GBP'],
  ...['GET', 'HEAD', 'OPTIONS', 'SIGINT', 'SIGTERM', 'ENOENT', 'ERR_STREAM_PREMATURE_CLOSE', 'NFKC', 'UTC'],
  ...['MAIL_FROM', 'PUBLIC_URL', 'SMTP_URL'],
]
/** The general text says everything there is to say, or the server never sends them. */
const WITHOUT_TEXT = [
  'BAD_REQUEST', // Only for requests that this app does not make.
  'INTERNAL_ERROR',
  'WRONG_PASSWORD', // Only two pages get it, and both have their own text.
  'UNBALANCED', // Logged and sent as INTERNAL_ERROR.
]

test('jeder Fehlercode des Servers hat einen Text', () => {
  const codes = Object.values(sources).flatMap((source) =>
    [...source.matchAll(/'([A-Z][A-Z\d]*(?:_[A-Z\d]+)*)'/g)].map(([, code]) => code!),
  )
  const found = new Set(codes.filter((code) => code.length > 1 && !NO_CODES.includes(code)))
  expect(found.size).toBeGreaterThan(50)
  expect([...found].filter((code) => !hasErrorText(code) && !WITHOUT_TEXT.includes(code))).toEqual([])
  // Neither list keeps what no longer exists.
  expect([...NO_CODES, ...WITHOUT_TEXT].filter((code) => !codes.includes(code))).toEqual([])
})
