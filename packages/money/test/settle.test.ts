import * as fc from 'fast-check'
import { computeBalances, MoneyError, suggestTransfers } from '../src/index.ts'
import { entry } from './arbitraries.ts'

test('grösste Schuld wird mit grösstem Guthaben verrechnet', () => {
  const balances = new Map([
    ['caro', -4500],
    ['ben', 3000],
    ['anna', 1500],
  ])
  expect(suggestTransfers(balances)).toEqual([
    { fromId: 'caro', toId: 'ben', amount: 3000 },
    { fromId: 'caro', toId: 'anna', amount: 1500 },
  ])
  expect(balances.get('caro')).toBe(-4500)
})

test('bei Gleichstand entscheidet die memberId, nicht die Reihenfolge', () => {
  const balances = new Map([
    ['dan', -100],
    ['ben', 100],
    ['caro', -100],
    ['anna', 100],
  ])
  expect(suggestTransfers(balances)).toEqual([
    { fromId: 'caro', toId: 'anna', amount: 100 },
    { fromId: 'dan', toId: 'ben', amount: 100 },
  ])
})

test('ausgeglichene Salden brauchen keine Zahlung', () => {
  expect(suggestTransfers(new Map([['anna', 0]]))).toEqual([])
  expect(suggestTransfers(new Map())).toEqual([])
})

test.each([[[-100, 99]], [[1]], [[-1]], [[Number.NaN]]])('Salden %j, die nicht 0 ergeben, werden abgelehnt', (values) => {
  const call = () => suggestTransfers(new Map(values.map((value, i) => [`m${i}`, value])))
  expect(call).toThrow(MoneyError)
  expect(call).toThrow(expect.objectContaining({ code: 'UNBALANCED' }))
})

test('nach allen Vorschlägen sind alle Salden 0, mit höchstens n-1 Zahlungen', () => {
  fc.assert(
    fc.property(fc.array(entry, { maxLength: 30 }), (entries) => {
      const balances = computeBalances(entries)
      const transfers = suggestTransfers(balances)
      expect(transfers.length).toBeLessThanOrEqual(Math.max(balances.size - 1, 0))
      expect(transfers.every((t) => t.amount > 0)).toBe(true)
      const after = computeBalances([...entries, ...transfers.map((t) => ({ kind: 'payment' as const, ...t }))])
      expect([...after.values()].every((v) => v === 0)).toBe(true)
    }),
  )
})
