import type { Rhythm } from '@wg-app/money'
import { ApiError } from '../../api/client'
import type { Template } from '../../api/money'
import type { Member } from '../../api/queries'
import { readSplit, toDraft, type SplitDraft } from '../money/split'

export type TemplateContent = Omit<Template, 'id' | 'pausedReason' | 'createdBy' | 'nextDueOn'>

export interface TemplateDraft {
  description: string
  amount: number | null
  payerId: string
  split: SplitDraft
  unit: Rhythm['unit']
  interval: string
  startOn: string
  endOn: string
}

export const templateDraft = ({ rhythm, split, endOn, ...template }: Template): TemplateDraft => ({
  description: template.description,
  amount: template.amount,
  payerId: template.payerId,
  split: toDraft(split),
  unit: rhythm.unit,
  interval: String(rhythm.interval),
  startOn: template.startOn,
  endOn: endOn ?? '',
})

export function rhythmOf({ unit, interval }: TemplateDraft): Rhythm | null {
  const number = Number(interval)
  return Number.isInteger(number) && number >= 1 && number <= 120 ? { unit, interval: number } : null
}

export const residentsOf = (members: Member[]) => members.filter(({ status }) => status === 'active')

/** What to send, or an error with the reason why this is not possible yet. */
export function readTemplate(draft: TemplateDraft, residents: Member[]): TemplateContent {
  const { description, amount, payerId, startOn, endOn } = draft
  const { split, rest } = readSplit(draft.split, amount, residents)
  const rhythm = rhythmOf(draft)
  if (!residents.some(({ id }) => id === payerId)) throw new ApiError(0, 'NO_PAYER')
  if (!split) throw new ApiError(0, 'NO_PARTICIPANTS')
  if (amount === null || rest !== 0) throw new ApiError(0, 'SHARE_SUM_MISMATCH')
  if (!rhythm) throw new ApiError(0, 'VALIDATION_ERROR')
  const forAll = draft.split.mode === 'equal' && draft.split.chosen === null
  return {
    description,
    amount,
    payerId,
    split: forAll ? { mode: 'equal', memberIds: 'all' } : split,
    rhythm,
    startOn,
    endOn: endOn || null,
  }
}
