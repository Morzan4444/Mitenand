import { ApiError, call, client } from '../src/api/client'
import { uploadPhoto } from '../src/api/photos'
import { createQueryClient, householdsQuery, meQuery, signIn, signOut } from '../src/api/queries'

const anna = { id: 'a', name: 'Anna', email: 'anna@example.com' }
const ben = { id: 'b', name: 'Ben', email: 'ben@example.com' }

/** What the server got: method and the person shown. */
const requests: [string, string | null][] = []
let answer = () => Response.json({})
beforeEach(() => {
  requests.length = 0
  answer = () => Response.json({})
})
afterEach(() => vi.unstubAllGlobals())

const options = {
  baseUrl: 'http://localhost',
  fetch: async (request: Request) => {
    requests.push([request.method, request.headers.get('x-acting-user')])
    return answer()
  },
}
const rename = () => call(client.PATCH('/api/v1/me', { ...options, body: { name: 'Neu' } }))

test('jede Änderung sagt, wessen Bildschirm sie auslöst', async () => {
  const queryClient = createQueryClient()
  await signOut(queryClient)
  await rename()
  await signIn(queryClient, anna)
  await rename()
  await call(client.GET('/api/v1/me', options))
  // Another window has changed the session, and this one does not know yet to whom.
  void queryClient.resetQueries(meQuery)
  await rename()
  await signIn(queryClient, ben)
  await rename()
  expect(requests.filter(([method]) => method !== 'GET')).toEqual([['PATCH', null], ['PATCH', 'a'], ['PATCH', 'a'], ['PATCH', 'b']])
  expect(requests.find(([method]) => method === 'GET')).toEqual(['GET', null])
})

test('auch ein Foto', async () => {
  const headers: string[][] = []
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {}
      status = 201
      onload = () => {}
      open() {}
      setRequestHeader(...header: string[]) {
        headers.push(header)
      }
      send() {
        this.onload()
      }
    },
  )
  await signIn(createQueryClient(), anna)
  const { signal } = new AbortController()
  await uploadPhoto({ hid: 'h', entryId: 'e', id: 'p', photo: new Blob(['x']), onProgress: () => {}, signal })
  expect(headers).toEqual([['x-acting-user', 'a']])
})

test('ist jemand anderes angemeldet, lädt die App neu, statt die Änderung zu wiederholen', async () => {
  const queryClient = createQueryClient()
  await signIn(queryClient, anna)
  queryClient.setQueryData(householdsQuery.queryKey, [])
  answer = () => Response.json({ error: { code: 'OTHER_USER', message: 'x' } }, { status: 409 })
  const write = queryClient.getMutationCache().build(queryClient, { mutationFn: rename })
  await expect(write.execute(undefined)).rejects.toEqual(new ApiError(409, 'OTHER_USER'))
  expect(queryClient.getQueryData(meQuery.queryKey)).toBeUndefined()
  expect(queryClient.getQueryData(householdsQuery.queryKey)).toBeUndefined()
  expect(requests.filter(([method]) => method === 'PATCH')).toHaveLength(1)
})

test('was auf eine Verbindung gewartet hat, behält die Person, der es gehört', async () => {
  await signIn(createQueryClient(), ben)
  const params = { path: { hid: 'h' } }
  const body = { id: 'x', name: 'Tee' }
  await call(client.POST('/api/v1/households/{hid}/shopping', { ...options, params, body, headers: { 'x-acting-user': 'a' } }))
  expect(requests).toEqual([['POST', 'a']])
})
