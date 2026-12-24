import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

/**
 * What a link from a mail carries after the "#". It contains a secret, so it is removed from the
 * address bar and the history at once and only stays in memory.
 */
export function useLinkParams(): URLSearchParams {
  const { hash, pathname } = useLocation()
  const navigate = useNavigate()
  const [params, setParams] = useState(() => new URLSearchParams(hash.slice(1)))
  useEffect(() => {
    if (!hash) return
    setParams(new URLSearchParams(hash.slice(1)))
    void navigate(pathname, { replace: true })
  }, [hash, pathname, navigate])
  return params
}
