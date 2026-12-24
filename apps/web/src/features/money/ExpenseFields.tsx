import type { Household, Member } from '../../api/queries'
import { AmountInput } from '../../components/AmountInput'
import { TextField } from '../../components/Field'
import { MemberPicker } from '../../components/MemberPicker'
import { Notice } from '../../components/Notice'
import { t } from '../../i18n/de'
import { todayIn } from './dates'
import { peopleFor, type ExpenseDraft } from './expense'
import { SplitFields } from './SplitFields'

interface Props {
  household: Household
  members: Member[]
  value: ExpenseDraft
  onChange: (draft: ExpenseDraft) => void
}

export const DESCRIPTION_RULES = { required: true, maxLength: 200, pattern: '.*\\S.*', autoComplete: 'off' }

export function ExpenseFields({ household, members, value, onChange }: Props) {
  const { currency, timezone } = household
  const today = todayIn(timezone)
  const { people, absent } = peopleFor(value, members, today)
  const set = (changes: Partial<ExpenseDraft>) => onChange({ ...value, ...changes })
  return (
    <>
      <AmountInput
        label={t('amount.label')}
        currency={currency}
        value={value.amount}
        onChange={(amount) => set({ amount })}
        required
      />
      <TextField
        label={t('expense.description')}
        value={value.description}
        onChange={(event) => set({ description: event.target.value })}
        {...DESCRIPTION_RULES}
      />
      <MemberPicker
        legend={t('expense.payer')}
        members={people}
        value={value.payerId}
        onChange={(payerId) => set({ payerId })}
      />
      <SplitFields
        people={people}
        amount={value.amount}
        currency={currency}
        value={value.split}
        onChange={(split) => set({ split })}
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
      {absent.map(({ id, name, status }) => (
        <Notice key={id}>
          {status === 'closed'
            ? t('expense.absent.closed', { name })
            : t(value.date < today ? 'expense.absent.past' : 'expense.absent.future', { name })}
        </Notice>
      ))}
    </>
  )
}
