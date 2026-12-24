import { resolveSplit, type Share, type Split } from '@wg-app/money'
import type { Template } from '../../api/money'

export type SplitMode = Split['mode']

/** What has been entered. Keeps the entries of all modes and of people who cannot take part right now. */
export interface SplitDraft {
  mode: SplitMode
  /** Null: everybody who can take part, whoever that is. */
  chosen: string[] | null
  weights: Record<string, string>
  amounts: Record<string, number | null>
}

export const emptySplit: SplitDraft = { mode: 'equal', chosen: null, weights: {}, amounts: {} }

export function toDraft(split: Template['split']): SplitDraft {
  switch (split.mode) {
    case 'equal':
      return { ...emptySplit, chosen: split.memberIds === 'all' ? null : split.memberIds }
    case 'weights':
      return {
        ...emptySplit,
        mode: 'weights',
        chosen: split.weights.map((w) => w.memberId),
        weights: Object.fromEntries(split.weights.map((w) => [w.memberId, String(w.weight)])),
      }
    case 'exact':
      return {
        ...emptySplit,
        mode: 'exact',
        chosen: split.shares.map((s) => s.memberId),
        amounts: Object.fromEntries(split.shares.map((s) => [s.memberId, s.amount])),
      }
  }
}

export const weightOf = ({ chosen, weights }: SplitDraft, id: string) =>
  weights[id] ?? (chosen === null || chosen.includes(id) ? '1' : '0')

export const WEIGHT_PATTERN = '[0-9]{0,4}'

/** Whether this person is meant to take part, able to or not. */
export function isIncluded(draft: SplitDraft, id: string): boolean {
  if (draft.mode === 'equal') return draft.chosen === null || draft.chosen.includes(id)
  if (draft.mode === 'weights') return Number(weightOf(draft, id)) > 0
  return (draft.amounts[id] ?? 0) > 0
}

export interface SplitResult {
  /** Null as long as nobody takes part. */
  split: Split | null
  /** Who pays how much; empty as long as that is not certain. */
  shares: Share[]
  /** With exact amounts, what is still to be distributed; negative if it is too much. */
  rest: number
}

/** The split among the people who can take part. */
export function readSplit(draft: SplitDraft, amount: number | null, people: { id: string }[]): SplitResult {
  const memberIds = people.map(({ id }) => id).filter((id) => isIncluded(draft, id))
  const split = memberIds.length === 0 ? null : build(draft, memberIds)
  const spread = split?.mode === 'exact' ? split.shares.reduce((sum, share) => sum + share.amount, 0) : 0
  const rest = draft.mode === 'exact' ? (amount ?? 0) - spread : 0
  const shares = split && amount !== null && rest === 0 ? resolveSplit(amount, split) : []
  return { split, shares, rest }
}

function build(draft: SplitDraft, memberIds: string[]): Split {
  switch (draft.mode) {
    case 'equal':
      return { mode: 'equal', memberIds }
    case 'weights':
      return { mode: 'weights', weights: memberIds.map((memberId) => ({ memberId, weight: Number(weightOf(draft, memberId)) })) }
    case 'exact':
      return { mode: 'exact', shares: memberIds.map((memberId) => ({ memberId, amount: draft.amounts[memberId]! })) }
  }
}
