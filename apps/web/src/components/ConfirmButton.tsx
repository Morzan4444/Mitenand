import { useEffect, useState } from 'react'

/** Long enough that a double click does not count as confirming. */
const PAUSE_MS = 500

interface Props {
  label: string
  /** Replaces the label after the first press; the second press runs the action. */
  confirmLabel: string
  /** What it is about, for screen readers, if there are several such buttons. */
  about?: string
  /** While the action is running. The button keeps the focus, so that the keyboard keeps its place. */
  disabled?: boolean
  onConfirm: () => void
}

/** For actions that cannot be undone. Leaving the button takes the first press back. */
export function ConfirmButton({ label, confirmLabel, about, disabled, onConfirm }: Props) {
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
      aria-busy={disabled || undefined}
      aria-disabled={disabled || (asking && !ready) || undefined}
      onBlur={() => setAsking(false)}
      onKeyDown={(event) => {
        // Holding Enter down repeats the click, and would answer the question that it has just asked.
        if (event.repeat && event.key === 'Enter') event.preventDefault()
      }}
      onClick={() => {
        if (disabled || (asking && !ready)) return
        if (asking) onConfirm()
        setAsking(!asking)
      }}
    >
      <span aria-live="polite">{asking ? confirmLabel : label}</span>
      {about && <span className="visually-hidden"> {about}</span>}
    </button>
  )
}
