import { render, screen } from '@testing-library/react'
import type { Entry } from '../src/api/money'
import { withDistinctNames } from '../src/api/names'
import type { Household, Member } from '../src/api/queries'
import { SettlementRow } from '../src/features/exit/SettlementRow'
import { People } from '../src/features/money/people'

const entry = (id: string, more: Partial<Entry>): Entry =>
  ({ id, version: 1, kind: 'expense', date: '2026-07-01', description: '', toId: null, direction: null, split: null, shares: [], ...more }) as Entry
const shares = (amounts: Record<string, number>) => Object.entries(amounts).map(([memberId, amount]) => ({ memberId, amount }))

/** Everything that can happen, with the effect on Caro (c) as somebody would work it out by hand. */
const cases: [Entry, number, string, string][] = [
  [
    entry('1', { description: 'Miete', amount: 180_000, payerId: 'a', shares: shares({ a: 60_000, b: 60_000, c: 60_000 }) }),
    -60_000,
    'Dein Anteil CHF 600.00 von CHF 1’800.00',
    'Anteil von Caro CHF 600.00 von CHF 1’800.00',
  ],
  [
    entry('2', { description: 'Strom', amount: 9_000, payerId: 'c', shares: shares({ b: 6_000, c: 3_000 }) }),
    6_000,
    'Du hast CHF 90.00 bezahlt, dein Anteil ist CHF 30.00',
    'Caro hat CHF 90.00 bezahlt, der eigene Anteil ist CHF 30.00',
  ],
  [
    entry('3', { description: 'Geschenk', amount: 1_000, payerId: 'c', shares: shares({ b: 1_000 }) }),
    1_000,
    'Du hast alles für andere bezahlt',
    'Caro hat alles für andere bezahlt',
  ],
  [entry('4', { kind: 'payment', amount: 20_000, payerId: 'c', toId: 'a' }), 20_000, 'Du hast bezahlt', 'Caro hat bezahlt'],
  [entry('5', { kind: 'payment', amount: 500, payerId: 'b', toId: 'c' }), -500, 'Du hast das Geld bekommen', 'Caro hat das Geld bekommen'],
  [
    entry('6', { kind: 'writeOff', direction: 'debt', amount: 30_000, payerId: 'c', shares: shares({ a: 30_000 }) }),
    30_000,
    'So viel musst du nicht mehr zahlen',
    'So viel muss Caro nicht mehr zahlen',
  ],
  [
    entry('7', { kind: 'writeOff', direction: 'debt', amount: 4_000, payerId: 'b', shares: shares({ a: 2_500, c: 1_500 }) }),
    -1_500,
    'Diesen Teil der Schulden hast du übernommen',
    'Diesen Teil der Schulden hat Caro übernommen',
  ],
  [
    entry('8', { kind: 'writeOff', direction: 'credit', amount: 700, payerId: 'c', shares: shares({ a: 700 }) }),
    -700,
    'Auf so viel hast du verzichtet',
    'Auf so viel hat Caro verzichtet',
  ],
  [
    entry('9', { kind: 'writeOff', direction: 'credit', amount: 900, payerId: 'a', shares: shares({ b: 500, c: 400 }) }),
    400,
    'So viel musst du dadurch weniger zahlen',
    'So viel muss Caro dadurch weniger zahlen',
  ],
]
const BALANCE = -5_300

const names = [{ id: 'a', name: 'Anna' }, { id: 'b', name: 'Ben' }, { id: 'c', name: 'Caro' }]
const peopleFor = (me: string) => new People(names, { currency: 'CHF', me: { id: me } } as Household)
/** "−CHF 1’234.50" in cents. */
const read = (text: string) => (text.startsWith('−') ? -1 : 1) * Math.round(Number(text.replace(/[^\d.]/g, '')) * 100)

test.each([['c', 2], ['a', 3]] as const)('die angezeigten Beträge ergeben zusammen den Saldo (gesehen von %s)', (me, words) => {
  render(
    <ul>
      {cases.map(([data]) => (
        <SettlementRow key={data.id} entry={data} mid="c" people={peopleFor(me)} />
      ))}
    </ul>,
  )
  const rows = screen.getAllByRole('listitem')
  const shown = rows.map((row) => row.querySelector('.money')!.textContent!)
  expect(shown.map(read)).toEqual(cases.map(([, effect]) => effect))
  expect(shown.map(read).reduce((sum, effect) => sum + effect)).toBe(BALANCE)
  expect(shown.slice(0, 2)).toEqual(['−CHF\u00a0600.00', '+CHF\u00a060.00'])
  rows.forEach((row, i) => expect(row.textContent!.replaceAll('\u00a0', ' ')).toContain(cases[i]![words]))
})

describe('gleiche Namen', () => {
  const stay = (id: string, name: string, joinedOn: string, leftOn: string | null = null) =>
    ({ id, name, joinedOn, leftOn, status: leftOn ? 'movedOut' : 'active' }) as Member
  const namesOf = (members: Member[]) => withDistinctNames(members, (member) => member).map(({ name }) => name)

  test('bleiben unverändert, wenn sie nur einmal vorkommen', () => {
    expect(namesOf([stay('a', 'Anna', '2026-01-01'), stay('b', 'Ben', '2026-01-01', '2026-02-01')])).toEqual(['Anna', 'Ben'])
  })

  test('wer hier wohnt, behält den Namen; frühere Aufenthalte nennen ihr Ende', () => {
    const members = [stay('1', 'Caro', '2025-01-01', '2025-06-30'), stay('2', 'Caro', '2025-08-01', '2026-02-01'), stay('3', 'Caro', '2026-03-01')]
    expect(namesOf(members)).toEqual(['Caro (bis 30. Juni 2025)', 'Caro (bis 1. Februar 2026)', 'Caro'])
  })

  test('wohnen zwei gleichzeitig hier, steht der Einzug dabei', () => {
    const members = [stay('1', 'Anna', '2025-01-01'), stay('2', 'Anna', '2026-03-01')]
    expect(namesOf(members)).toEqual(['Anna (seit 1. Januar 2025)', 'Anna (seit 1. März 2026)'])
  })

  test('auch bei gleichem Datum bleiben sie verschieden, in jeder Reihenfolge gleich', () => {
    const members = [stay('1', 'Anna', '2026-03-01'), stay('2', 'Anna', '2026-03-01')]
    expect(namesOf(members)).toEqual(['Anna (seit 1. März 2026, Nr. 1)', 'Anna (seit 1. März 2026, Nr. 2)'])
    expect(namesOf([...members].reverse())).toEqual(['Anna (seit 1. März 2026, Nr. 2)', 'Anna (seit 1. März 2026, Nr. 1)'])
  })

  test('ohne Zeitraum bleibt der Name, wie er ist', () => {
    expect(withDistinctNames([{ id: '1', name: 'Anna' }], () => undefined)).toEqual([{ id: '1', name: 'Anna' }])
  })
})
