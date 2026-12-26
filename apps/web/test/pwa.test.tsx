import { QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router'
import { client } from '../src/api/client'
import { createQueryClient, meQuery } from '../src/api/queries'
import { lastKnown } from '../src/features/lists/lastKnown'
import { outbox } from '../src/features/lists/outbox'
import { registerServiceWorker, useNewVersion } from '../src/pwa'

test('eine neue Version wartet, bis gesendet ist und nichts nur im Speicher des Fensters steht', async () => {
  const serviceWorker = Object.assign(new EventTarget(), { controller: {}, register: async () => ({ update: async () => {} }) })
  vi.stubGlobal('navigator', Object.create(navigator, { serviceWorker: { value: serviceWorker } }))
  const reload = vi.fn()
  vi.stubGlobal('location', { ...window.location, reload })
  registerServiceWorker()
  serviceWorker.dispatchEvent(new Event('controllerchange'))

  const queryClient = createQueryClient()
  queryClient.setQueryData(meQuery.queryKey, { id: 'a', name: 'Anna', email: 'anna@example.com' })
  let go: (path: string) => void = () => {}
  function App() {
    useNewVersion()
    go = useNavigate()
    return null
  }
  // Without a connection, and with a full storage: the change exists only here.
  vi.spyOn(client, 'PATCH').mockRejectedValue(new Error('offline'))
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('voll', 'QuotaExceededError')
  })
  outbox(queryClient).add('h', { kind: 'change', id: 'Milch', changes: { checked: true } })
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
  expect(queryClient.isMutating()).toBe(0)
  render(<QueryClientProvider client={queryClient}><MemoryRouter><App /></MemoryRouter></QueryClientProvider>)
  act(() => go('/a'))
  expect(reload).not.toHaveBeenCalled()

  setItem.mockRestore()
  lastKnown(queryClient).forgetAll('a')
  act(() => go('/b'))
  expect(reload).toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
