import { useId, useState, type ComponentProps, type InvalidEvent, type ReactNode } from 'react'
import { t } from '../i18n/de'

interface FrameProps {
  label: string
  hint?: string | undefined
  error?: string | undefined
  /** Receives the attributes that connect the control with label, hint and error. */
  children: (control: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode
}

/** Label, hint and error around any control. */
export function Field({ label, hint, error, children }: FrameProps) {
  const id = useId()
  const note = error ?? hint
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        ...(note && { 'aria-describedby': `${id}-note` }),
        ...(error && { 'aria-invalid': true as const }),
      })}
      {note && (
        <p id={`${id}-note`} className={error ? 'field-error' : 'field-hint'}>
          {note}
        </p>
      )}
    </div>
  )
}

type TextFieldProps = Omit<ComponentProps<'input'>, 'id' | 'children'> & { label: string; hint?: string }

/**
 * An input whose rules are the native attributes (required, minLength, type). `Form` triggers the
 * check; the message appears below the field instead of in a browser bubble.
 */
export function TextField({ label, hint, type, onChange, ...input }: TextFieldProps) {
  const [error, setError] = useState<string>()
  const [visible, setVisible] = useState(false)
  const isPassword = type === 'password'
  return (
    <Field label={label} hint={hint} error={error}>
      {(control) => (
        <div className="field-row">
          <input
            {...input}
            {...control}
            type={isPassword && visible ? 'text' : type}
            onInvalid={(event) => {
              event.preventDefault()
              setError(messageFor(event))
            }}
            onChange={(event) => {
              setError(undefined)
              onChange?.(event)
            }}
          />
          {isPassword && (
            <button type="button" className="button quiet" onClick={() => setVisible(!visible)}>
              <span aria-hidden="true">{t(visible ? 'field.hide' : 'field.show')}</span>
              <span className="visually-hidden">{t(visible ? 'field.hidePassword' : 'field.showPassword')}</span>
            </button>
          )}
        </div>
      )}
    </Field>
  )
}

/** For names: at least one character that is not a space, and no longer than the server accepts. */
export const NAME_RULES = { required: true, maxLength: 60, pattern: '.*\\S.*' }

function messageFor({ currentTarget: { validity, minLength, type } }: InvalidEvent<HTMLInputElement>): string {
  if (validity.tooShort) return t('field.invalid.tooShort', { min: String(minLength) })
  if (validity.typeMismatch) return t('field.invalid.email')
  // An incomplete date counts as empty.
  if (type === 'date') return t('field.invalid.date')
  return t('field.invalid.missing')
}

type SelectFieldProps = Omit<ComponentProps<'select'>, 'id'> & { label: string; hint?: string }

export function SelectField({ label, hint, children, ...select }: SelectFieldProps) {
  return (
    <Field label={label} hint={hint}>
      {(control) => (
        <select {...select} {...control}>
          {children}
        </select>
      )}
    </Field>
  )
}
