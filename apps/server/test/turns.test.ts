import { setImmediate as nextRound } from 'node:timers/promises'
import { createTurns } from '../src/receipts/turns.js'

/** Jobs that end only when told, and the order in which they started. */
function setUp() {
  const takeTurns = createTurns()
  const started: string[] = []
  const ends = new Map<string, { resolve: () => void; reject: (error: Error) => void }>()
  const add = (user: string, name: string) =>
    takeTurns(user, () => {
      started.push(name)
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      ends.set(name, { resolve, reject })
      return promise
    })
  const end = async (name: string) => {
    ends.get(name)!.resolve()
    await nextRound()
  }
  return { started, ends, add, end }
}

test('eine lange Schlange einer Person hält die anderen nicht auf, und es läuft immer nur eine Arbeit', async () => {
  const { started, add, end } = setUp()
  const all = [add('Anna', 'a1'), add('Anna', 'a2'), add('Anna', 'a3'), add('Anna', 'a4'), add('Ben', 'b1'), add('Ben', 'b2'), add('Caro', 'c1')]
  const order = ['a1', 'a2', 'b1', 'c1', 'a3', 'b2', 'a4']
  for (const [i, name] of order.entries()) {
    expect(started).toEqual(order.slice(0, i + 1))
    await end(name)
  }
  await Promise.all(all)
  add('Ben', 'b3')
  expect(started.at(-1)).toBe('b3')
})

test('nach einem Fehler geht es weiter', async () => {
  const { started, ends, add, end } = setUp()
  const failing = expect(add('Anna', 'a1')).rejects.toThrow('kaputt')
  const next = add('Ben', 'b1')
  ends.get('a1')!.reject(new Error('kaputt'))
  await failing
  await nextRound()
  expect(started).toEqual(['a1', 'b1'])
  await end('b1')
  await next
})
