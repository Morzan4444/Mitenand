import { formatBytes } from '../src/i18n/de'

const MB = 1024 * 1024

test.each([
  [0, '0 MB'],
  [262_144_000, '250 MB'],
  [1023 * MB, '1’023 MB'],
  [1024 * MB, '1 GB'],
  [4_000_000_000, '3.7 GB'],
  [20 * 1024 * MB, '20 GB'],
])('%i Bytes: %s', (bytes, text) => {
  expect(formatBytes(bytes).replace('\u00a0', ' ')).toBe(text)
})
