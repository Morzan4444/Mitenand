import { useEffect, useState } from 'react'

/** Long enough that a double click does not count as confirming. */
const PAUSE_MS = 500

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
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!asking) return
    const timer = setTimeout(() => setReady(true), PAUSE_MS)
    return () => {
      clearTimeout(timer)
      setReady(false)
    }
  }, [asking])
  return (
    <button
      type="button"
      className={asking ? 'button danger' : 'button quiet'}
      disabled={disabled}
      aria-disabled={(asking && !ready) || undefined}
      onBlur={() => setAsking(false)}
      onClick={() => {
        if (asking && !ready) return
        if (asking) onConfirm()
        setAsking(!asking)
      }}
    >
      <span aria-live="polite">{asking ? confirmLabel : label}</span>
    </button>
  )
}
