import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { shoppingQuery, tasksQuery } from './lists'
import { householdsQuery, meQuery, refreshSoon } from './queries'

const FIRST_RETRY = 5_000
const MAX_RETRY = 60_000

type Topic = 'shopping' | 'tasks'
const TOPICS: readonly Topic[] = ['shopping', 'tasks']

interface Listener {
  /** These lists may have changed. Also called after every connecting, because messages are not repeated. */
  onChange: (topics: readonly Topic[]) => void
  /** The server answers, but not with a stream. The browser does not tell why. */
  onRefused: () => void
}

/**
 * Tells when others change something, until the returned function is called. Only connected while
 * the window is visible: each connection takes one of the few that a browser opens to a server, and
 * a forgotten tab would keep its session and the household alive.
 */
function listen(hid: string, { onChange, onRefused }: Listener): () => void {
  let source: EventSource | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = FIRST_RETRY

  const disconnect = () => {
    source?.close()
    source = undefined
    clearTimeout(timer)
  }
  const connect = () => {
    const current = new EventSource(`/api/v1/households/${hid}/events`)
    source = current
    current.addEventListener('open', () => {
      delay = FIRST_RETRY
      onChange(TOPICS)
    })
    current.addEventListener('change', ({ data }) => {
      onChange(TOPICS.filter((topic) => data === topic || data === 'all'))
    })
    // Another window needs the place. Connecting again would only take it away from there.
    current.addEventListener('bye', disconnect)
    current.addEventListener('error', () => {
      const isRefused = current.readyState === EventSource.CLOSED
      // The browser would try again at its own pace, or never.
      disconnect()
      timer = setTimeout(connect, delay)
      delay = Math.min(delay * 2, MAX_RETRY)
      if (isRefused) onRefused()
    })
  }
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') return disconnect()
    if (source) return
    disconnect()
    delay = FIRST_RETRY
    connect()
  }

  onVisibility()
  document.addEventListener('visibilitychange', onVisibility)
  return () => {
    document.removeEventListener('visibilitychange', onVisibility)
    disconnect()
  }
}

/** Keeps the lists of a household up to date while others change them; does nothing without one. */
export function useLive(hid: string | undefined): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (hid === undefined) return
    const keys = { shopping: shoppingQuery(hid).queryKey, tasks: tasksQuery(hid).queryKey }
    // Whether the person is still signed in and still lives here.
    const access = [meQuery.queryKey, householdsQuery.queryKey]
    const checkAccess = () => access.forEach((queryKey) => void queryClient.invalidateQueries({ queryKey }))
    return listen(hid, {
      onChange: (topics) => {
        topics.forEach((topic) => refreshSoon(queryClient, keys[topic]))
        // The server is back, so its last answer to this no longer counts.
        if (access.some((queryKey) => queryClient.getQueryState(queryKey)?.status === 'error')) checkAccess()
      },
      onRefused: checkAccess,
    })
  }, [hid, queryClient])
}
