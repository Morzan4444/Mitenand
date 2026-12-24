import { compareIds, MoneyError } from './split.ts'

export type Transfer = { fromId: string; toId: string; amount: number }

/** Payments that bring all balances to 0, at most one less than there are members. */
export function suggestTransfers(balances: Map<string, number>): Transfer[] {
  if ([...balances.values()].reduce((sum, balance) => sum + balance, 0) !== 0) {
    throw new MoneyError('UNBALANCED', 'Die Salden ergeben zusammen nicht 0.')
  }
  const open = [...balances].map(([memberId, balance]) => ({ memberId, balance }))
  open.sort((a, b) => compareIds(a.memberId, b.memberId))

  const transfers: Transfer[] = []
  // Each round settles the largest debt against the largest credit and clears at least one of them.
  for (;;) {
    let debtor: (typeof open)[number] | undefined
    let creditor: (typeof open)[number] | undefined
    for (const member of open) {
      if (member.balance < (debtor?.balance ?? 0)) debtor = member
      if (member.balance > (creditor?.balance ?? 0)) creditor = member
    }
    if (!debtor || !creditor) return transfers

    const amount = Math.min(-debtor.balance, creditor.balance)
    debtor.balance += amount
    creditor.balance -= amount
    transfers.push({ fromId: debtor.memberId, toId: creditor.memberId, amount })
  }
}
