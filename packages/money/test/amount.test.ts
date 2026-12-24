import * as fc from 'fast-check'
import { formatAmount, parseAmount } from '../src/index.ts'

test('liest Beträge in Schweizer Schreibweisen', () => {
  expect(['12,50', '12.5', "1'234.50", '1’234.50', '7'].map(parseAmount)).toEqual([1250, 1250, 123450, 123450, 700])
  expect([' 7 ', '0.05', '1’000’000', '1000000.00'].map(parseAmount)).toEqual([700, 5, 100_000_000, 100_000_000])
})

test.each([
  ...['', '0', '-5', '1.234', '1,234.50', 'abc'],
  ...['0.00', '+5', '.50', '12.', '1 000', '1e3', 'CHF 5', '12.345', '1.2.3'],
  ...["12'34", "1'2345", "1234'567", "1''000", "'100", "100'", "0'500"],
  ...['1000000.01', '1000001', '9'.repeat(400)],
])('lehnt «%s» ab', (input) => {
  expect(parseAmount(input)).toBeNull()
})

test.each<[number, string]>([
  [0, 'CHF 0.00'],
  [5, 'CHF 0.05'],
  [-5, 'CHF -0.05'],
  [700, 'CHF 7.00'],
  [123450, 'CHF 1’234.50'],
  [-123450, 'CHF -1’234.50'],
  [100_000_000, 'CHF 1’000’000.00'],
])('formatiert %i Rappen', (cents, text) => {
  expect(formatAmount(cents, 'CHF')).toBe(text)
})

test('nennt die Währung der WG', () => {
  expect(formatAmount(1250, 'EUR')).toBe('EUR 12.50')
})

test('jeder formatierte Betrag wird wieder gleich gelesen', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 100_000_000 }), (cents) => {
      expect(parseAmount(formatAmount(cents, 'CHF').slice('CHF '.length))).toBe(cents)
    }),
  )
})
