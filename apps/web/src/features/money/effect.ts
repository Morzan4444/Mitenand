import { computeBalances } from '@wg-app/money'
import type { Entry } from '../../api/money'
import type { People } from './people'

/** By how much the entry changes the balance of this member, in cents. */
export function effectOn(memberId: string, { kind, payerId, toId, direction, amount, shares }: Entry): number {
  const entry =
    kind === 'expense'
      ? { kind, payerId, amount, shares }
      : kind === 'payment'
        ? { kind, fromId: payerId, toId: toId!, amount }
        : { kind, memberId: payerId, direction: direction!, amount, shares }
  return computeBalances([entry]).get(memberId) ?? 0
}

/** Why the entry changes the balance of this member. */
export function explainEffect(memberId: string, entry: Entry, people: People): string {
  const { kind, payerId, direction, amount, shares } = entry
  const share = shares.find((s) => s.memberId === memberId)?.amount ?? 0
  const values = { amount: people.money(amount), share: people.money(share) }
  const isPayer = payerId === memberId
  if (kind === 'payment') return people.say(isPayer ? 'entry.paid' : 'effect.received', memberId)
  if (kind === 'writeOff') {
    if (direction === 'debt') return people.say(isPayer ? 'effect.remitted' : 'effect.takenOver', memberId)
    return people.say(isPayer ? 'effect.waived' : 'effect.relieved', memberId)
  }
  if (!isPayer) return people.say('effect.share', memberId, values)
  return people.say(share === 0 ? 'effect.paidForOthers' : 'effect.paidWithShare', memberId, values)
}
