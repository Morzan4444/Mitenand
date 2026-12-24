import { ApiError } from '../../api/client'
import type { Entry } from '../../api/money'
import type { Household, Member } from '../../api/queries'
import { AmountInput } from '../../components/AmountInput'
import { TextField } from '../../components/Field'
import { MemberPicker } from '../../components/MemberPicker'
import { t } from '../../i18n/de'
import { todayIn } from './dates'

export interface PaymentDraft {
  date: string
  description: string
  amount: number | null
  payerId: string | null
  toId: string | null
}

export const newPayment = ({ timezone, me }: Household): PaymentDraft => ({
  date: todayIn(timezone),
  description: '',
  amount: null,
  payerId: me.id,
  toId: null,
})

export const paymentDraft = ({ date, description, amount, payerId, toId }: Entry): PaymentDraft => ({
  date,
  description,
  amount,
  payerId,
  toId,
})

export function readPayment({ date, description, amount, payerId, toId }: PaymentDraft) {
  if (!payerId || !toId) throw new ApiError(0, 'NO_PAYMENT_PARTNER')
  if (amount === null) throw new ApiError(0, 'VALIDATION_ERROR')
  return { date, description, amount, payerId, toId }
}

interface Props {
  household: Household
  members: Member[]
  value: PaymentDraft
  onChange: (draft: PaymentDraft) => void
}

export function PaymentFields({ household, members, value, onChange }: Props) {
  const set = (changes: Partial<PaymentDraft>) => onChange({ ...value, ...changes })
  // People who moved out still pay their debts.
  const people = members.filter(({ status }) => status !== 'closed')
  const others = people.filter(({ id }) => id !== value.payerId)
  return (
    <>
      <MemberPicker
        legend={t('payment.from')}
        members={people}
        value={value.payerId}
        onChange={(payerId) => set({ payerId, ...(payerId === value.toId && { toId: null }) })}
      />
      <MemberPicker legend={t('payment.to')} members={others} value={value.toId} onChange={(toId) => set({ toId })} />
      <AmountInput
        label={t('amount.label')}
        currency={household.currency}
        value={value.amount}
        onChange={(amount) => set({ amount })}
        required
      />
      <TextField
        label={t('expense.date')}
        type="date"
        value={value.date}
        onChange={(event) => set({ date: event.target.value })}
        min="1900-01-01"
        max="9999-12-31"
        required
      />
      <TextField
        label={t('payment.note')}
        hint={t('payment.noteHint')}
        value={value.description}
        onChange={(event) => set({ description: event.target.value })}
        maxLength={200}
        autoComplete="off"
      />
    </>
  )
}
