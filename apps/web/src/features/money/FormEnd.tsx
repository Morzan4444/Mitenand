import { useEffect, useRef, type ReactNode } from 'react'

/** The end of a long form. Stays in view on phones, so that saving never needs scrolling. */
export function FormEnd({ children }: { children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  // Keeps the field with the focus above the bar, whatever its height with a message in it.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      document.documentElement.style.setProperty('--form-end', `${bar.current?.offsetHeight ?? 0}px`)
    })
    observer.observe(bar.current!)
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty('--form-end')
    }
  }, [])
  return (
    <div ref={bar} className="form-end">
      {children}
    </div>
  )
}
