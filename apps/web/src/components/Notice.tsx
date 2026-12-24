import type { ReactNode } from 'react'

/** Confirms something that has just happened. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="notice">
      <p>{children}</p>
    </div>
  )
}
