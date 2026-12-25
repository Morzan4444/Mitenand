import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { outbox } from './features/lists/outbox'
import { photoQueue } from './features/money/photoQueue'

let newVersionReady = false

export function registerServiceWorker(): void {
  // Missing without HTTPS, for example on a home server in the local network.
  const { serviceWorker } = navigator
  if (!serviceWorker) return
  // The very first service worker belongs to the version that is already running.
  let hadController = serviceWorker.controller !== null
  serviceWorker.addEventListener('controllerchange', () => {
    newVersionReady = hadController
    hadController = true
  })
  void serviceWorker.register('/sw.js').then((registration) => {
    // An installed app can stay open for weeks, so look for a new version whenever it comes back.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => {})
    })
  })
}

/**
 * Loads a new version when the person moves to another page, where no input can get lost. Waits as
 * long as something is being saved, a photo has not arrived, or a change exists only in this window.
 */
export function useNewVersion(): void {
  const { pathname } = useLocation()
  const queryClient = useQueryClient()
  useEffect(() => {
    const isBusy = queryClient.isMutating() > 0 || photoQueue(queryClient).isOpen() || outbox(queryClient).isOpen()
    if (newVersionReady && !isBusy) window.location.reload()
  }, [pathname, queryClient])
}
