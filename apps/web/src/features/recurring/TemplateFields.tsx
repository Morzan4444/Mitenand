import type { Rhythm } from '@wg-app/money'
import type { Household, Member } from '../../api/queries'
import { AmountInput } from '../../components/AmountInput'
import { SelectField, TextField } from '../../components/Field'
import { MemberPicker } from '../../components/MemberPicker'
import { Notice } from '../../components/Notice'
import { t } from '../../i18n/de'
import { DESCRIPTION_RULES } from '../money/ExpenseFields'
import { isIncluded } from '../money/split'
import { SplitFields } from '../money/SplitFields'
import { describeRhythm } from './rhythm'
import { residentsOf, rhythmOf, type TemplateDraft } from './template'

const units: Rhythm['unit'][] = ['week', 'month', 'year']

interface Props {
  household: Household
  members: Member[]
  value: TemplateDraft
  onChange: (draft: TemplateDraft) => void
}

export function TemplateFields({ household, members, value, onChange }: Props) {
  const set = (changes: Partial<TemplateDraft>) => onChange({ ...value, ...changes })
  const residents = residentsOf(members)
  const absent = members.filter(
    ({ id, status }) =>
      status !== 'active' && (id === value.payerId || (value.split.chosen !== null && isIncluded(value.split, id))),
  )
  const rhythm = rhythmOf(value)
  return (
    <>
      <AmountInput
        label={t('amount.label')}
        currency={household.currency}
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
        members={residents}
        value={value.payerId}
        onChange={(payerId) => set({ payerId })}
      />
      <SplitFields
        dynamic
        people={residents}
        amount={value.amount}
        currency={household.currency}
        value={value.split}
        onChange={(split) => set({ split })}
      />
      {absent.map(({ id, name }) => (
        <Notice key={id}>{t('recurring.absent', { name })}</Notice>
      ))}
      <div className="field-pair">
        <TextField
          label={t('rhythm.every')}
          type="number"
          inputMode="numeric"
          min={1}
          max={120}
          step={1}
          value={value.interval}
          onChange={(event) => set({ interval: event.target.value })}
          required
        />
        <SelectField
          label={t('rhythm.unit')}
          value={value.unit}
          onChange={(event) => set({ unit: event.target.value as Rhythm['unit'] })}
        >
          {units.map((unit) => (
            <option key={unit} value={unit}>
              {t(value.interval === '1' ? `rhythm.${unit}.singular` : `rhythm.${unit}.plural`)}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField
        label={t('recurring.startOn')}
        type="date"
        value={value.startOn}
        min="1900-01-01"
        max="9999-12-31"
        onChange={(event) => set({ startOn: event.target.value })}
        required
      />
      <p role="status">
        {rhythm && value.startOn && t('recurring.summary', { rhythm: describeRhythm(rhythm, value.startOn) })}
      </p>
      <TextField
        label={t('recurring.endOn')}
        hint={t('recurring.endOnHint')}
        type="date"
        value={value.endOn}
        max="9999-12-31"
        onChange={(event) => set({ endOn: event.target.value })}
      />
    </>
  )
}
