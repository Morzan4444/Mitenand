import { useCallback, useSyncExternalStore } from 'react'
import { todayIn } from '../money/dates'

const CHECK_MS = 30_000

/** Timers may stand still while the window is hidden, so it also looks when it is shown again. */
function subscribe(onChange: () => void): () => void {
  const timer = setInterval(onChange, CHECK_MS)
  document.addEventListener('visibilitychange', onChange)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onChange)
  }
}

/** `todayIn` for screens that stay open: they change at midnight. */
export const useToday = (timeZone: string) =>
  useSyncExternalStore(
    subscribe,
    useCallback(() => todayIn(timeZone), [timeZone]),
  )
