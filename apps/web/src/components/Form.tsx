import type { ReactNode } from 'react'

interface Props {
  /** Only called when all fields are valid. */
  onSubmit: (values: Record<string, string>) => void
  children: ReactNode
}

/** A form that leaves the error messages to its fields and moves the focus to the first wrong one. */
export function Form({ onSubmit, children }: Props) {
  return (
    <form
      noValidate
      className="stack"
      onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        if (!form.checkValidity()) {
          form.querySelector<HTMLElement>(':invalid')?.focus()
          return
        }
        onSubmit(Object.fromEntries(new FormData(form)) as Record<string, string>)
      }}
    >
      {children}
    </form>
  )
}

export function SubmitButton({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <button type="submit" className="button primary" disabled={pending}>
      {children}
    </button>
  )
}
