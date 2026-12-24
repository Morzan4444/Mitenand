import { ApiError } from '../src/api/client'
import { createQueryClient, householdsQuery, meQuery, membersQuery, signIn, signOut } from '../src/api/queries'

const anna = { id: 'a', name: 'Anna', email: 'anna@example.com' }
const ben = { id: 'b', name: 'Ben', email: 'ben@example.com' }

/** Anna is signed in and has looked at her household. */
function annasCache() {
  const queryClient = createQueryClient()
  queryClient.setQueryData(meQuery.queryKey, anna)
  queryClient.setQueryData(householdsQuery.queryKey, [])
  queryClient.setQueryData(membersQuery('h').queryKey, [])
  return queryClient
}
const cachedKeys = (queryClient: ReturnType<typeof annasCache>) =>
  queryClient.getQueryCache().getAll().map(({ queryKey }) => queryKey[0])

test('eine Änderung am eigenen Konto behält den Rest', () => {
  const queryClient = annasCache()
  queryClient.setQueryData(meQuery.queryKey, { ...anna, name: 'Annina' })
  expect(cachedKeys(queryClient)).toEqual(['me', 'households', 'household'])
})

test('ist jemand anderes angemeldet, bleibt nichts von der vorherigen Person', () => {
  const queryClient = annasCache()
  queryClient.setQueryData(meQuery.queryKey, ben)
  expect(cachedKeys(queryClient)).toEqual(['me'])
})

test('auch nach dem Ende der Sitzung bleibt nichts', async () => {
  const queryClient = annasCache()
  const failing = queryClient.fetchQuery({
    queryKey: ['household', 'h', 'x'],
    queryFn: () => Promise.reject(new ApiError(401, 'UNAUTHENTICATED')),
  })
  await expect(failing).rejects.toBeInstanceOf(ApiError)
  expect(queryClient.getQueryData(meQuery.queryKey)).toBeNull()
  expect(cachedKeys(queryClient)).toEqual(['me'])
})

test.each([
  ['Anmelden', (c: ReturnType<typeof annasCache>) => signIn(c, ben), ben],
  ['Abmelden', (c: ReturnType<typeof annasCache>) => signOut(c), null],
])('%s: eine ältere Antwort auf «me» kommt nicht mehr dazwischen', async (_, change, expected) => {
  const queryClient = annasCache()
  let answer = (_user: typeof anna) => {}
  const old = queryClient
    .fetchQuery({ ...meQuery, staleTime: 0, queryFn: () => new Promise<typeof anna>((resolve) => (answer = resolve)) })
    .catch(() => {})
  await change(queryClient)
  answer(anna)
  await old
  expect(queryClient.getQueryData(meQuery.queryKey)).toEqual(expected)
})
