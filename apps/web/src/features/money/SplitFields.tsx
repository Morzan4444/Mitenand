import { formatAmount } from '@wg-app/money'
import { useId } from 'react'
import { AmountInput } from '../../components/AmountInput'
import { Field } from '../../components/Field'
import { MemberPicker } from '../../components/MemberPicker'
import { t } from '../../i18n/de'
import { isIncluded, readSplit, WEIGHT_PATTERN, weightOf, type SplitDraft, type SplitMode } from './split'

interface Props {
  /** Who can take part. */
  people: { id: string; name: string }[]
  amount: number | null
  currency: string
  value: SplitDraft
  onChange: (draft: SplitDraft) => void
  /** For recurring expenses: offers "everybody who lives here then" as a choice of its own. */
  dynamic?: boolean
}

const modes: SplitMode[] = ['equal', 'weights', 'exact']

export function SplitFields({ people, amount, currency, value, onChange, dynamic }: Props) {
  const { split, shares, rest } = readSplit(value, amount, people)
  const money = (cents: number) => formatAmount(cents, currency)
  const shareOf = (id: string) => shares.find(({ memberId }) => memberId === id)?.amount
  const forAll = dynamic && value.chosen === null

  const choose = (ids: string[]) => {
    // Whoever cannot take part on this date is back as soon as the date fits again.
    const hidden = (value.chosen ?? []).filter((id) => !people.some((person) => person.id === id))
    onChange({ ...value, chosen: [...ids, ...hidden] })
  }

  return (
    <>
      <Choice
        legend={t('split.title')}
        options={modes.map((mode) => ({ value: mode, label: t(`split.${mode}`) }))}
        value={value.mode}
        onChange={(mode) => onChange({ ...value, mode })}
      />
      {value.mode === 'equal' && dynamic && (
        <Choice
          legend={t('split.forWhom')}
          options={[
            { value: 'all', label: t('split.everybody') },
            { value: 'some', label: t('split.some') },
          ]}
          value={forAll ? 'all' : 'some'}
          onChange={(who) => onChange({ ...value, chosen: who === 'all' ? null : people.map(({ id }) => id) })}
        />
      )}
      {value.mode === 'equal' && !forAll && (
        <div className="split">
          <MemberPicker
            multiple
            legend={t(dynamic ? 'split.who' : 'split.forWhom')}
            members={people}
            value={people.map(({ id }) => id).filter((id) => isIncluded(value, id))}
            onChange={choose}
          />
          {shares.length > 0 && <p className="field-hint">{perPerson(shares.map((s) => s.amount), money)}</p>}
        </div>
      )}
      {value.mode === 'weights' && (
        <fieldset className="split">
          <legend>{t('split.weightsLegend')}</legend>
          <p className="field-hint">{t('split.weightsHint')}</p>
          {people.map(({ id, name }) => (
            <div key={id} className="split-row">
              <Field label={name}>
                {(control) => (
                  <input
                    {...control}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    pattern={WEIGHT_PATTERN}
                    value={weightOf(value, id)}
                    onFocus={(event) => event.target.select()}
                    onChange={({ target }) => {
                      const digits = target.value.replace(/\D/g, '').slice(0, 4)
                      onChange({ ...value, weights: { ...value.weights, [id]: digits } })
                    }}
                  />
                )}
              </Field>
              <span className="split-share">{shareOf(id) === undefined ? '–' : money(shareOf(id)!)}</span>
            </div>
          ))}
        </fieldset>
      )}
      {value.mode === 'exact' && (
        <fieldset className="split">
          <legend>{t('split.exactLegend')}</legend>
          <p className="field-hint">{t('split.exactHint')}</p>
          {people.map(({ id, name }) => (
            <div key={id} className="split-row">
              <AmountInput
                label={name}
                currency={currency}
                allowZero
                value={value.amounts[id] ?? null}
                onChange={(cents) => onChange({ ...value, amounts: { ...value.amounts, [id]: cents } })}
              />
            </div>
          ))}
        </fieldset>
      )}
      {value.mode === 'exact' && (
        <p role="status" className={rest === 0 && split ? 'split-rest done' : 'split-rest'}>
          {amount === null
            ? t('split.amountFirst')
            : rest === 0
              ? t('split.fits')
              : t(rest > 0 ? 'split.missing' : 'split.tooMuch', { amount: money(Math.abs(rest)) })}
        </p>
      )}
    </>
  )
}

/** Leftover cents make the shares differ by one. */
function perPerson(amounts: number[], money: (cents: number) => string): string {
  const [least, most] = [Math.min(...amounts), Math.max(...amounts)]
  if (least === most) return t('split.each', { amount: money(least) })
  return t('split.eachAbout', { least: money(least), most: money(most) })
}

interface ChoiceProps<T extends string> {
  legend: string
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}

export function Choice<T extends string>({ legend, options, value, onChange }: ChoiceProps<T>) {
  const group = useId()
  return (
    <fieldset className="picker">
      <legend>{legend}</legend>
      <div className="picker-options">
        {options.map((option) => (
          <label key={option.value} className="picker-option">
            <input
              type="radio"
              name={group}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
