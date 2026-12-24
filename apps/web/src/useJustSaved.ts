import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

/** Whether the previous page has just saved something. Told once, not again after reloading or going back. */
export function useJustSaved(): boolean {
  const { pathname, state } = useLocation()
  const navigate = useNavigate()
  const told = (state as { saved?: true } | null)?.saved === true
  const [saved] = useState(told)
  useEffect(() => {
    if (told) void navigate(pathname, { replace: true, state: null })
  }, [told, navigate, pathname])
  return saved
}
