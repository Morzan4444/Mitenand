/** Highest amount of a single booking, in cents (Rappen). */
export const MAX_AMOUNT = 100_000_000

export type MoneyErrorCode =
  | 'INVALID_AMOUNT'
  | 'NO_PARTICIPANTS'
  | 'DUPLICATE_MEMBER'
  | 'INVALID_WEIGHT'
  | 'INVALID_SHARE'
  | 'SHARE_SUM_MISMATCH'
  | 'INVALID_INTERVAL'
  | 'UNBALANCED'

export class MoneyError extends Error {
  readonly code: MoneyErrorCode

  constructor(code: MoneyErrorCode, message: string) {
    super(message)
    this.name = 'MoneyError'
    this.code = code
  }
}

export type Share = { memberId: string; amount: number }

export type Split =
  | { mode: 'equal'; memberIds: string[] }
  | { mode: 'weights'; weights: { memberId: string; weight: number }[] }
  | { mode: 'exact'; shares: Share[] }

/** Locale-independent order, so that every machine distributes leftover cents alike. */
export const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Splits `total` cents into one share per participant, sorted by memberId. */
export function resolveSplit(total: number, split: Split): Share[] {
  if (!Number.isInteger(total) || total <= 0 || total > MAX_AMOUNT) {
    throw new MoneyError('INVALID_AMOUNT', 'Der Betrag muss zwischen 0.01 und 1’000’000.00 liegen.')
  }
  switch (split.mode) {
    case 'equal':
      return byWeight(
        total,
        split.memberIds.map((memberId) => ({ memberId, weight: 1 })),
      )
    case 'weights':
      return byWeight(total, split.weights)
    case 'exact':
      return exactShares(total, split.shares)
  }
}

function checkParticipants(entries: { memberId: string }[]) {
  if (entries.length === 0) {
    throw new MoneyError('NO_PARTICIPANTS', 'Mindestens eine Person muss beteiligt sein.')
  }
  if (new Set(entries.map((e) => e.memberId)).size !== entries.length) {
    throw new MoneyError('DUPLICATE_MEMBER', 'Jede Person darf nur einmal vorkommen.')
  }
}

// Largest remainder method. BigInt because total * weight can exceed the safe integers.
function byWeight(total: number, weights: { memberId: string; weight: number }[]): Share[] {
  checkParticipants(weights)
  if (!weights.every((w) => Number.isSafeInteger(w.weight) && w.weight > 0)) {
    throw new MoneyError('INVALID_WEIGHT', 'Gewichte müssen ganze Zahlen grösser als 0 sein.')
  }
  const weightSum = weights.reduce((sum, w) => sum + BigInt(w.weight), 0n)
  const parts = weights.map(({ memberId, weight }) => {
    const scaled = BigInt(total) * BigInt(weight)
    return { memberId, amount: Number(scaled / weightSum), remainder: scaled % weightSum }
  })
  const leftover = total - parts.reduce((sum, p) => sum + p.amount, 0)
  parts.sort((a, b) => {
    if (a.remainder === b.remainder) return compareIds(a.memberId, b.memberId)
    return a.remainder > b.remainder ? -1 : 1
  })
  return parts
    .map(({ memberId, amount }, i) => ({ memberId, amount: i < leftover ? amount + 1 : amount }))
    .sort((a, b) => compareIds(a.memberId, b.memberId))
}

function exactShares(total: number, shares: Share[]): Share[] {
  checkParticipants(shares)
  if (!shares.every((s) => Number.isInteger(s.amount) && s.amount >= 0)) {
    throw new MoneyError('INVALID_SHARE', 'Anteile müssen ganze Rappen und dürfen nicht negativ sein.')
  }
  if (shares.reduce((sum, s) => sum + s.amount, 0) !== total) {
    throw new MoneyError('SHARE_SUM_MISMATCH', 'Die Anteile ergeben nicht den Gesamtbetrag.')
  }
  return shares
    // Adding 0 turns -0 into 0.
    .map(({ memberId, amount }) => ({ memberId, amount: amount + 0 }))
    .sort((a, b) => compareIds(a.memberId, b.memberId))
}
