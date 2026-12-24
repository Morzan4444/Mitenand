/** Loaded afresh, the modules have a channel of their own, like those of another window. */
async function openWindow() {
  vi.resetModules()
  const api = await import('../src/api/queries')
  const { ApiError } = await import('../src/api/client')
  const queryClient = api.createQueryClient()
  queryClient.setQueryData(api.meQuery.queryKey, anna)
  queryClient.setQueryData(api.householdsQuery.queryKey, [])
  return { ...api, ApiError, queryClient, keys: () => queryClient.getQueryCache().getAll().map((q) => q.queryKey[0]) }
}
const anna = { id: 'a', name: 'Anna', email: 'anna@example.com' }
const ben = { id: 'b', name: 'Ben', email: 'ben@example.com' }

const sent: unknown[] = []
const listener = new BroadcastChannel('session')
listener.onmessage = ({ data }) => sent.push(data)
beforeEach(() => {
  sent.length = 0
})
afterAll(() => listener.close())
/** Longer than an answer from another window would take. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

test('eine neue Anmeldung leert die anderen Fenster, ohne Daten zu verschicken und ohne Echo', async () => {
  const first = await openWindow()
  const second = await openWindow()
  await second.signIn(second.queryClient, ben)
  await settled()
  expect(first.queryClient.getQueryData(first.meQuery.queryKey)).toBeUndefined()
  expect(first.keys()).toEqual(['me'])
  expect(second.queryClient.getQueryData(second.meQuery.queryKey)).toEqual(ben)
  expect(sent).toEqual(['changed'])
})

test('das Ende der Sitzung erfahren die anderen Fenster einmal', async () => {
  const first = await openWindow()
  const second = await openWindow()
  const refused = () =>
    second.queryClient
      .fetchQuery({
        queryKey: ['household'],
        queryFn: () => Promise.reject(new second.ApiError(401, 'UNAUTHENTICATED')),
      })
      .catch(() => {})
  await refused()
  await refused()
  await settled()
  expect(first.queryClient.getQueryData(first.meQuery.queryKey)).toBeUndefined()
  expect(sent).toEqual(['changed'])
})

test('dieselbe Person nochmals anzumelden stört die anderen Fenster nicht', async () => {
  const first = await openWindow()
  const second = await openWindow()
  await second.signIn(second.queryClient, anna)
  await settled()
  expect(first.keys()).toEqual(['me', 'households'])
  expect(sent).toEqual([])
})
