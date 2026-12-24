import * as fc from 'fast-check'
import { MAX_AMOUNT, MoneyError, resolveSplit, type Split } from '../src/index.ts'
import { splitCase } from './arbitraries.ts'

const sum = (shares: { amount: number }[]) => shares.reduce((total, s) => total + s.amount, 0)

function codeOf(total: number, split: Split) {
  try {
    resolveSplit(total, split)
  } catch (error) {
    expect(error).toBeInstanceOf(MoneyError)
    return (error as MoneyError).code
  }
  return undefined
}

test('gleiche Aufteilung: Restrappen nach memberId, Ergebnis sortiert', () => {
  expect(resolveSplit(1000, { mode: 'equal', memberIds: ['c', 'a', 'b'] })).toEqual([
    { memberId: 'a', amount: 334 },
    { memberId: 'b', amount: 333 },
    { memberId: 'c', amount: 333 },
  ])
})

test('Gewichte: Restrappen nach grösstem Rest', () => {
  // exakt: a 14.29, b 28.57, c 57.14
  const weights = [
    { memberId: 'c', weight: 4 },
    { memberId: 'a', weight: 1 },
    { memberId: 'b', weight: 2 },
  ]
  expect(resolveSplit(100, { mode: 'weights', weights })).toEqual([
    { memberId: 'a', amount: 14 },
    { memberId: 'b', amount: 29 },
    { memberId: 'c', amount: 57 },
  ])
})

test('Gewichte bleiben auch bei riesigen Zahlen exakt', () => {
  const weight = Number.MAX_SAFE_INTEGER
  const weights = [
    { memberId: 'a', weight: weight - 1 },
    { memberId: 'b', weight },
  ]
  // b hat den grösseren Rest, obwohl sich die Gewichte nur um 1 unterscheiden
  expect(resolveSplit(99_999_999, { mode: 'weights', weights })).toEqual([
    { memberId: 'a', amount: 49_999_999 },
    { memberId: 'b', amount: 50_000_000 },
  ])
})

test('exakte Anteile werden sortiert übernommen, 0 ist erlaubt', () => {
  const shares = [
    { memberId: 'b', amount: 1000 },
    { memberId: 'a', amount: 0 },
  ]
  expect(resolveSplit(1000, { mode: 'exact', shares })).toEqual([shares[1], shares[0]])
})

const one: Split = { mode: 'equal', memberIds: ['a'] }
const exact = (...amounts: number[]): Split => ({
  mode: 'exact',
  shares: amounts.map((amount, i) => ({ memberId: `m${i}`, amount })),
})
const weighted = (weight: number): Split => ({ mode: 'weights', weights: [{ memberId: 'a', weight }] })

test.each<[string, number, Split, string]>([
  ['Betrag 0', 0, one, 'INVALID_AMOUNT'],
  ['negativer Betrag', -1, one, 'INVALID_AMOUNT'],
  ['Bruchteil eines Rappens', 10.5, one, 'INVALID_AMOUNT'],
  ['Betrag NaN', Number.NaN, one, 'INVALID_AMOUNT'],
  ['Betrag über dem Maximum', 100_000_001, one, 'INVALID_AMOUNT'],
  ['niemand beteiligt', 100, { mode: 'equal', memberIds: [] }, 'NO_PARTICIPANTS'],
  ['keine Gewichte', 100, { mode: 'weights', weights: [] }, 'NO_PARTICIPANTS'],
  ['keine Anteile', 100, exact(), 'NO_PARTICIPANTS'],
  ['Person doppelt', 1000, { mode: 'equal', memberIds: ['a', 'a'] }, 'DUPLICATE_MEMBER'],
  ['Gewicht 0', 100, weighted(0), 'INVALID_WEIGHT'],
  ['negatives Gewicht', 100, weighted(-1), 'INVALID_WEIGHT'],
  ['gebrochenes Gewicht', 100, weighted(1.5), 'INVALID_WEIGHT'],
  ['unsicher grosses Gewicht', 100, weighted(2 ** 53), 'INVALID_WEIGHT'],
  ['negativer Anteil', 100, exact(101, -1), 'INVALID_SHARE'],
  ['gebrochener Anteil', 100, exact(99.5, 0.5), 'INVALID_SHARE'],
  ['Anteile zu klein', 1000, exact(999), 'SHARE_SUM_MISMATCH'],
  ['Anteile zu gross', 1000, exact(1001), 'SHARE_SUM_MISMATCH'],
])('lehnt ab: %s', (_name, total, split, code) => {
  expect(codeOf(total, split)).toBe(code)
})

test('ein Anteil von -0 wird zu 0', () => {
  const shares = resolveSplit(100, exact(100, -0))
  expect(Object.is(shares[1]?.amount, 0)).toBe(true)
})

test('der Höchstbetrag ist erlaubt', () => {
  expect(MAX_AMOUNT).toBe(100_000_000)
  expect(resolveSplit(MAX_AMOUNT, one)).toEqual([{ memberId: 'a', amount: MAX_AMOUNT }])
})

test('die Anteile ergeben immer genau den Gesamtbetrag', () => {
  fc.assert(
    fc.property(splitCase, ({ total, split }) => {
      const shares = resolveSplit(total, split)
      expect(sum(shares)).toBe(total)
      expect(shares.every((s) => Number.isInteger(s.amount) && s.amount >= 0)).toBe(true)
    }),
  )
})

test('gleiche und gewichtete Anteile liegen weniger als 1 Rappen neben der exakten Quote', () => {
  fc.assert(
    fc.property(splitCase, ({ total, split }) => {
      fc.pre(split.mode !== 'exact')
      const weights =
        split.mode === 'weights'
          ? split.weights
          : split.mode === 'equal'
            ? split.memberIds.map((memberId) => ({ memberId, weight: 1 }))
            : []
      const weightSum = weights.reduce((acc, w) => acc + BigInt(w.weight), 0n)
      const amounts = new Map(resolveSplit(total, split).map((s) => [s.memberId, s.amount]))
      expect(amounts.size).toBe(weights.length)
      for (const { memberId, weight } of weights) {
        // |amount - total * weight / weightSum| < 1, without rounding
        const difference = BigInt(amounts.get(memberId)!) * weightSum - BigInt(total) * BigInt(weight)
        expect(difference > -weightSum && difference < weightSum).toBe(true)
      }
    }),
  )
})

test('die Reihenfolge der Eingabe ändert die Anteile nicht', () => {
  fc.assert(
    fc.property(splitCase, fc.array(fc.nat(), { minLength: 6, maxLength: 6 }), ({ total, split }, keys) => {
      const shuffled = <T>(items: T[]) =>
        items
          .map((item, i) => ({ item, key: keys[i]! }))
          .sort((a, b) => a.key - b.key)
          .map(({ item }) => item)
      const reordered: Split =
        split.mode === 'equal'
          ? { mode: 'equal', memberIds: shuffled(split.memberIds) }
          : split.mode === 'weights'
            ? { mode: 'weights', weights: shuffled(split.weights) }
            : { mode: 'exact', shares: shuffled(split.shares) }
      expect(resolveSplit(total, reordered)).toEqual(resolveSplit(total, split))
    }),
  )
})
