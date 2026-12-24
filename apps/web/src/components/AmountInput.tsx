import { formatAmount, parseAmount } from '@wg-app/money'
import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n/de'
import { Field } from './Field'

interface Props {
  label: string
  hint?: string
  currency: string
  /** In cents; null while the field is empty or does not contain a valid amount. */
  value: number | null
  onChange: (cents: number | null) => void
  required?: boolean
}

const toText = (cents: number | null) => (cents === null ? '' : formatAmount(cents, '').trim())

export function AmountInput({ label, hint, currency, value, onChange, required = false }: Props) {
  const [text, setText] = useState(() => toText(value))
  const [checked, setChecked] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  // The parent has set another amount than the one typed here.
  const [lastValue, setLastValue] = useState(value)
  if (value !== lastValue) {
    setLastValue(value)
    if (value !== parseAmount(text)) {
      setText(toText(value))
      setChecked(false)
    }
  }

  const invalid = text.trim() !== '' && parseAmount(text) === null
  // Lets the check in `Form` stop here.
  useEffect(() => input.current?.setCustomValidity(invalid ? t('amount.invalid') : ''), [invalid])

  const missing = required && text.trim() === ''
  const error = invalid ? t('amount.invalid') : missing ? t('field.invalid.missing') : undefined

  return (
    <Field label={label} hint={hint} error={checked ? error : undefined}>
      {(control) => (
        <div className="amount">
          <span aria-hidden="true">{currency}</span>
          <input
            {...control}
            ref={input}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            required={required}
            value={text}
            onChange={(event) => {
              setText(event.target.value)
              setChecked(false)
              onChange(parseAmount(event.target.value))
            }}
            onBlur={() => {
              if (invalid) setChecked(true)
              else setText(toText(parseAmount(text)))
            }}
            onInvalid={(event) => {
              event.preventDefault()
              setChecked(true)
            }}
          />
        </div>
      )}
    </Field>
  )
}
