import type { Split } from '@wg-app/money'
import { ApiError } from '../../api/client'
import type { Entry } from '../../api/money'
import type { Household, Member } from '../../api/queries'
import { residentsOn, todayIn } from './dates'
import { emptySplit, isIncluded, readSplit, toDraft, type SplitDraft } from './split'

export interface ExpenseDraft {
  date: string
  description: string
  amount: number | null
  payerId: string
  split: SplitDraft
}

export interface ExpenseContent {
  date: string
  description: string
  amount: number
  payerId: string
  split: Split
}

export const newExpense = ({ timezone, me }: Household): ExpenseDraft => ({
  date: todayIn(timezone),
  description: '',
  amount: null,
  payerId: me.id,
  split: emptySplit,
})

export const expenseDraft = ({ date, description, amount, payerId, split }: Entry): ExpenseDraft => ({
  date,
  description,
  amount,
  payerId,
  split: split ? toDraft(split) : emptySplit,
})

/**
 * Who can take part on the chosen date, and who was meant to but cannot. The draft itself is never
 * cut down: while a date is being typed it passes through days on which hardly anybody lived there.
 */
export function peopleFor(draft: ExpenseDraft, members: Member[], today: string) {
  const people = residentsOn(members, draft.date || today)
  const usual = residentsOn(members, today)
  const wanted = members.filter(
    ({ id }) =>
      id === draft.payerId || (isIncluded(draft.split, id) && (draft.split.chosen !== null || usual.some((m) => m.id === id))),
  )
  return { people, absent: wanted.filter((member) => !people.includes(member)) }
}

/** What to send, or an error with the reason why this is not possible yet. */
export function readExpense(draft: ExpenseDraft, people: Member[]): ExpenseContent {
  const { date, description, amount, payerId } = draft
  const { split, rest } = readSplit(draft.split, amount, people)
  if (!people.some(({ id }) => id === payerId)) throw new ApiError(0, 'NO_PAYER')
  if (!split) throw new ApiError(0, 'NO_PARTICIPANTS')
  if (amount === null || rest !== 0) throw new ApiError(0, 'SHARE_SUM_MISMATCH')
  return { date, description, amount, payerId, split }
}

/** False only while the exact amounts do not add up; everything else is explained after pressing save. */
export const addsUp = ({ split, amount }: Pick<ExpenseDraft, 'split' | 'amount'>, people: { id: string }[]) =>
  readSplit(split, amount, people).rest === 0

/**
 * Takes over what others have changed in the meantime, except for the fields that were edited here.
 */
export function mergeDraft<T extends object>(mine: T, before: T, now: T): T {
  const untouched = (Object.keys(now) as (keyof T)[]).filter((k) => JSON.stringify(mine[k]) === JSON.stringify(before[k]))
  return { ...mine, ...Object.fromEntries(untouched.map((k) => [k, now[k]])) }
}
