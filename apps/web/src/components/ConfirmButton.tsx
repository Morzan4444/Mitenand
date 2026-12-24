import { useState } from 'react'

interface Props {
  label: string
  /** Replaces the label after the first press; the second press runs the action. */
  confirmLabel: string
  disabled?: boolean
  onConfirm: () => void
}

/** For actions that cannot be undone. Leaving the button takes the first press back. */
export function ConfirmButton({ label, confirmLabel, disabled, onConfirm }: Props) {
  const [asking, setAsking] = useState(false)
  return (
    <button
      type="button"
      className={asking ? 'button danger' : 'button quiet'}
      disabled={disabled}
      onBlur={() => setAsking(false)}
      onClick={() => {
        if (asking) onConfirm()
        setAsking(!asking)
      }}
    >
      <span aria-live="polite">{asking ? confirmLabel : label}</span>
    </button>
  )
}
