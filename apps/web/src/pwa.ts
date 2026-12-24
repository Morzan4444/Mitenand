import { useEffect } from 'react'
import { useLocation } from 'react-router'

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

/** Loads a new version when the person moves to another page, where no input can get lost. */
export function useNewVersion(): void {
  const { pathname } = useLocation()
  useEffect(() => {
    if (newVersionReady) window.location.reload()
  }, [pathname])
}
