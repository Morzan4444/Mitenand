import * as fc from 'fast-check'
import { resolveSplit, type Entry, type Split } from '../src/index.ts'

const MEMBERS = ['anna', 'ben', 'caro', 'dan', 'eva', 'finn']

const member = fc.constantFrom(...MEMBERS)
const amount = fc.integer({ min: 1, max: 100_000_000 })
const members = fc
  .subarray(MEMBERS, { minLength: 1 })
  .chain((ids) => fc.shuffledSubarray(ids, { minLength: ids.length }))

export const splitCase: fc.Arbitrary<{ total: number; split: Split }> = fc
  .tuple(amount, members)
  .chain(([total, memberIds]) => {
    const n = memberIds.length
    const equal = fc.constant<Split>({ mode: 'equal', memberIds })
    const weight = fc.oneof(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }))
    const weights = fc.array(weight, { minLength: n, maxLength: n }).map<Split>((w) => ({
      mode: 'weights',
      weights: memberIds.map((memberId, i) => ({ memberId, weight: w[i]! })),
    }))
    // Cutting 0..total at random points gives shares that add up to total.
    const cuts = fc.array(fc.integer({ min: 0, max: total }), { minLength: n - 1, maxLength: n - 1 })
    const exact = cuts.map<Split>((c) => {
      const points = [0, ...c.sort((a, b) => a - b), total]
      const shares = memberIds.map((memberId, i) => ({ memberId, amount: points[i + 1]! - points[i]! }))
      return { mode: 'exact', shares }
    })
    return fc.oneof(equal, weights, exact).map((split) => ({ total, split }))
  })

export const entry: fc.Arbitrary<Entry> = fc.oneof(
  fc.tuple(member, splitCase).map(
    ([payerId, { total, split }]): Entry => ({
      kind: 'expense',
      payerId,
      amount: total,
      shares: resolveSplit(total, split),
    }),
  ),
  fc.record({ kind: fc.constant('payment' as const), fromId: member, toId: member, amount }),
  fc.tuple(member, fc.constantFrom('debt' as const, 'credit' as const), splitCase).map(
    ([memberId, direction, { total, split }]): Entry => ({
      kind: 'writeOff',
      memberId,
      direction,
      amount: total,
      shares: resolveSplit(total, split),
    }),
  ),
)
