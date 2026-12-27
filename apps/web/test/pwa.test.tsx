import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router'
import { client } from '../src/api/client'
import { createQueryClient, meQuery } from '../src/api/queries'
import { lastKnown } from '../src/features/lists/lastKnown'
import { outbox } from '../src/features/lists/outbox'
import { takeOffChecked } from '../src/features/lists/takeOff'
import { registerServiceWorker, useNewVersion } from '../src/pwa'

/** The app with a new version ready. */
function openApp(queryClient: QueryClient) {
  const serviceWorker = Object.assign(new EventTarget(), { controller: {}, register: async () => ({ update: async () => {} }) })
  vi.stubGlobal('navigator', Object.create(navigator, { serviceWorker: { value: serviceWorker } }))
  const reload = vi.fn()
  vi.stubGlobal('location', { ...window.location, reload })
  registerServiceWorker()
  serviceWorker.dispatchEvent(new Event('controllerchange'))
  let navigate: (path: string) => void = () => {}
  function App() {
    useNewVersion()
    navigate = useNavigate()
    return null
  }
  const open = () =>
    render(<QueryClientProvider client={queryClient}><MemoryRouter><App /></MemoryRouter></QueryClientProvider>)
  return { reload, open, go: (path: string) => act(() => navigate(path)) }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('eine neue Version wartet, bis gesendet ist und nichts nur im Speicher des Fensters steht', async () => {
  const queryClient = createQueryClient()
  queryClient.setQueryData(meQuery.queryKey, { id: 'a', name: 'Anna', email: 'anna@example.com' })
  const { reload, open, go } = openApp(queryClient)
  // Without a connection, and with a full storage: the change exists only here.
  vi.spyOn(client, 'PATCH').mockRejectedValue(new Error('offline'))
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('voll', 'QuotaExceededError')
  })
  outbox(queryClient).add('h', { kind: 'change', id: 'Milch', changes: { checked: true } })
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
  expect(queryClient.isMutating()).toBe(0)
  open()
  go('/a')
  expect(reload).not.toHaveBeenCalled()

  setItem.mockRestore()
  lastKnown(queryClient).forgetAll('a')
  go('/b')
  expect(reload).toHaveBeenCalled()
})

test('eine neue Version wartet auch, bis nach einer Ausgabe feststeht, was von der Liste kann', async () => {
  const queryClient = createQueryClient()
  const { reload, open, go } = openApp(queryClient)
  let answer = (_: unknown) => {}
  const load = vi.spyOn(client, 'GET').mockImplementation((() => new Promise((done) => (answer = done))) as never)
  const done = takeOffChecked(queryClient, 'h', ['Milch'])
  await vi.waitFor(() => expect(load).toHaveBeenCalled())
  open()
  go('/a')
  expect(reload).not.toHaveBeenCalled()
  answer({ data: { items: [] }, response: new Response() })
  await done
  go('/b')
  expect(reload).toHaveBeenCalled()
})
