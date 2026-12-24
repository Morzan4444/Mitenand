import * as fc from 'fast-check'
import { computeBalances, resolveSplit, type Entry } from '../src/index.ts'
import { entry } from './arbitraries.ts'

const shares = (...pairs: [string, number][]) => pairs.map(([memberId, amount]) => ({ memberId, amount }))

// Caro -4500, Ben 3000, Anna 1500
const beforeWriteOff: Entry[] = [
  { kind: 'expense', payerId: 'ben', amount: 3000, shares: shares(['caro', 3000]) },
  { kind: 'expense', payerId: 'anna', amount: 1500, shares: shares(['caro', 1500]) },
]

test('Ausgabe: zahlende Person im Plus, Anteile im Minus', () => {
  const balances = computeBalances([
    {
      kind: 'expense',
      payerId: 'anna',
      amount: 900,
      shares: resolveSplit(900, { mode: 'equal', memberIds: ['anna', 'ben', 'caro'] }),
    },
  ])
  expect(Object.fromEntries(balances)).toEqual({ anna: 600, ben: -300, caro: -300 })
})

test('Zahlung: from im Plus, to im Minus', () => {
  const balances = computeBalances([{ kind: 'payment', fromId: 'caro', toId: 'ben', amount: 500 }])
  expect(Object.fromEntries(balances)).toEqual({ caro: 500, ben: -500 })
})

test('Abschreibung einer Schuld wird auf die übrigen verteilt', () => {
  const balances = computeBalances([
    ...beforeWriteOff,
    { kind: 'writeOff', memberId: 'caro', direction: 'debt', amount: 4500, shares: shares(['anna', 2250], ['ben', 2250]) },
  ])
  expect(Object.fromEntries(balances)).toEqual({ caro: 0, ben: 750, anna: -750 })
})

test('Verzicht auf ein Guthaben wirkt umgekehrt', () => {
  const balances = computeBalances([
    { kind: 'expense', payerId: 'caro', amount: 1000, shares: shares(['anna', 500], ['ben', 500]) },
    { kind: 'writeOff', memberId: 'caro', direction: 'credit', amount: 1000, shares: shares(['anna', 500], ['ben', 500]) },
  ])
  expect(Object.fromEntries(balances)).toEqual({ caro: 0, anna: 0, ben: 0 })
})

test('ohne Buchungen gibt es keine Salden', () => {
  expect(computeBalances([])).toEqual(new Map())
})

test('die Summe aller Salden ist immer 0', () => {
  fc.assert(
    fc.property(fc.array(entry, { maxLength: 30 }), (entries) => {
      const total = [...computeBalances(entries).values()].reduce((a, b) => a + b, 0)
      expect(total).toBe(0)
    }),
  )
})
