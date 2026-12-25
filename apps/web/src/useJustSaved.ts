import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

/** What the previous page has just done. Told once, not again after reloading or going back. */
export const useJustSaved = () => useTold('saved')

/** `what` is the key in the state that the previous page has passed to `navigate`. */
export function useTold(what: 'saved' | 'savedDone' | 'linksRevoked'): boolean {
  const { pathname, state } = useLocation()
  const navigate = useNavigate()
  const told = (state as Partial<Record<typeof what, true>> | null)?.[what] === true
  const [first] = useState(told)
  useEffect(() => {
    if (told) void navigate(pathname, { replace: true, state: null })
  }, [told, navigate, pathname])
  return first
}
