import type { Share } from './split.ts'

export type Entry =
  | { kind: 'expense'; payerId: string; amount: number; shares: Share[] }
  | { kind: 'payment'; fromId: string; toId: string; amount: number }
  | { kind: 'writeOff'; memberId: string; direction: 'debt' | 'credit'; amount: number; shares: Share[] }

/**
 * Balance per member in cents: positive is owed to them, negative is what they owe.
 * The balances add up to 0 as long as the shares of every entry add up to its amount.
 */
export function computeBalances(entries: Entry[]): Map<string, number> {
  const balances = new Map<string, number>()
  const add = (memberId: string, amount: number) => balances.set(memberId, (balances.get(memberId) ?? 0) + amount)

  for (const entry of entries) {
    switch (entry.kind) {
      case 'expense':
        add(entry.payerId, entry.amount)
        for (const share of entry.shares) add(share.memberId, -share.amount)
        break
      case 'payment':
        add(entry.fromId, entry.amount)
        add(entry.toId, -entry.amount)
        break
      case 'writeOff': {
        const sign = entry.direction === 'debt' ? 1 : -1
        add(entry.memberId, sign * entry.amount)
        for (const share of entry.shares) add(share.memberId, -sign * share.amount)
        break
      }
    }
  }
  return balances
}
