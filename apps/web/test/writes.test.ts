import { CancelledError, QueryObserver } from '@tanstack/react-query'
import { ApiError } from '../src/api/client'
import { Changes, sameContent } from '../src/api/content'
import { entryKeys } from '../src/api/money'
import { createQueryClient, fetchForWrite, householdsQuery, meQuery, membersQuery, refreshSoon, signOut } from '../src/api/queries'
import { photoQueue, preparePhotos } from '../src/features/money/photoQueue'

const upload = vi.hoisted(() => vi.fn())
vi.mock('../src/api/photos', async (original) => ({ ...(await original<object>()), uploadPhoto: upload }))
beforeEach(() => {
  upload.mockReset()
})

const anna = { id: 'a', name: 'Anna', email: 'anna@example.com' }
const balances = ['household', 'h', 'balances']

/** Runs a write that ends like this and tells which queries are known to be outdated afterwards. */
async function outdatedAfter(end: () => Promise<unknown>, meta?: { affects: readonly (readonly unknown[])[] }) {
  const queryClient = createQueryClient()
  const keys = [meQuery.queryKey, householdsQuery.queryKey, membersQuery('h').queryKey, balances]
  for (const key of keys) queryClient.setQueryData(key as string[], key === meQuery.queryKey ? anna : [])
  const mutation = queryClient.getMutationCache().build(queryClient, { mutationFn: end, ...(meta && { meta }) })
  await mutation.execute(undefined).catch(() => {})
  const outdated = keys.filter((key) => queryClient.getQueryState(key as string[])?.isInvalidated !== false)
  return outdated.map((key) => key.join(' '))
}
const failWith = (status: number, code: string) => () => Promise.reject(new ApiError(status, code))
const all = ['households', 'household h members', 'household h balances']

describe('Nach einer Änderung', () => {
  test.each([
    ['mit Erfolg', () => Promise.resolve()],
    ['ohne Antwort', failWith(0, 'NETWORK_ERROR')],
    ['mit fremder Antwort eines Proxys', failWith(502, 'UNKNOWN')],
    ['mit Fehler im Server', failWith(500, 'INTERNAL_ERROR')],
    ['weil der Stand hier alt war', failWith(409, 'ENTRY_CHANGED')],
  ])('%s gilt alles als veraltet, ohne dass jemand daran denken muss', async (_, end) => {
    expect(await outdatedAfter(end)).toEqual(all)
  })

  test.each([failWith(0, 'NO_PAYER'), failWith(403, 'ADMIN_REQUIRED'), failWith(429, 'TOO_MANY_REQUESTS')])('nicht, wenn sicher nichts geschah', async (end) => {
    expect(await outdatedAfter(end)).toEqual([])
  })

  test('nur das Betroffene, wenn das bekannt ist', async () => {
    const affects = entryKeys('h')
    expect(await outdatedAfter(() => Promise.resolve(), { affects })).toEqual(['household h balances'])
    expect(await outdatedAfter(failWith(0, 'NETWORK_ERROR'), { affects })).toEqual(['household h balances'])
  })
})

describe('Was eine laufende Änderung selbst noch lädt', () => {
  const options = { queryKey: ['household', 'h', 'entries', 'one', 'e'] }

  test('nimmt ihr keine andere Änderung in derselben WG weg; danach gilt es als veraltet', async () => {
    const queryClient = createQueryClient()
    let answer = (_: string) => {}
    const loading = fetchForWrite(queryClient, { ...options, queryFn: () => new Promise<string>((done) => (answer = done)) })
    const other = queryClient.getMutationCache().build(queryClient, { mutationFn: () => Promise.resolve() })
    await other.execute(undefined)
    answer('alt')
    await expect(loading).resolves.toBe('alt')
    // It may be from before the other write.
    await vi.waitFor(() => expect(queryClient.getQueryState(options.queryKey)).toBeUndefined())
  })

  test('auch die Nachricht über eine fremde Änderung bricht es nicht ab', async () => {
    const queryClient = createQueryClient()
    let answer = (_: string) => {}
    const loading = fetchForWrite(queryClient, { ...options, queryFn: () => new Promise<string>((done) => (answer = done)) })
    const cancel = vi.spyOn(queryClient, 'cancelQueries')
    refreshSoon(queryClient, ['household', 'h', 'entries'])
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
    answer('alt')
    await expect(loading).resolves.toBe('alt')
  })

  test('auch dann nicht, wenn eine Seite schon dasselbe lädt: deren Antwort kann von vorher sein', async () => {
    const queryClient = createQueryClient()
    const loadsOfPage = vi.fn(() => new Promise<string>(() => {}))
    const page = new QueryObserver(queryClient, { ...options, queryFn: loadsOfPage })
    onTestFinished(page.subscribe(() => {}))
    let answer = (_: string) => {}
    const loading = fetchForWrite(queryClient, { ...options, queryFn: () => new Promise<string>((done) => (answer = done)) })
    const cancel = vi.spyOn(queryClient, 'cancelQueries')
    refreshSoon(queryClient, ['household', 'h', 'entries'])
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
    answer('neu')
    await expect(loading).resolves.toBe('neu')
    expect(page.getCurrentResult().data).toBe('neu')
  })

  test('abgebrochen gilt es nicht als beantwortet, auch wenn inzwischen ein anderes Fenster etwas hingelegt hat', async () => {
    const queryClient = createQueryClient()
    queryClient.setQueryData(options.queryKey, 'alt')
    onTestFinished(new QueryObserver(queryClient, { ...options, queryFn: async () => 'alt', staleTime: Infinity }).subscribe(() => {}))
    const queryFn = vi.fn(() => new Promise<string>(() => {}))
    const loading = fetchForWrite(queryClient, { ...options, queryFn })
    const ended = expect(loading).rejects.toBeInstanceOf(CancelledError)
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalled())
    queryClient.setQueryData(options.queryKey, 'aus dem anderen Fenster')
    await queryClient.cancelQueries({ queryKey: options.queryKey })
    await ended
  })

  test('laden zwei Änderungen gleichzeitig dasselbe, bekommen beide die Antwort', async () => {
    const queryClient = createQueryClient()
    let answer = (_: string) => {}
    const queryFn = vi.fn(() => new Promise<string>((done) => (answer = done)))
    const loading = [fetchForWrite(queryClient, { ...options, queryFn }), fetchForWrite(queryClient, { ...options, queryFn })]
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalled())
    answer('neu')
    await expect(Promise.all(loading)).resolves.toEqual(['neu', 'neu'])
  })

  test('endet, wenn sich jemand anderes anmeldet', async () => {
    const queryClient = createQueryClient()
    queryClient.setQueryData(meQuery.queryKey, anna)
    const loading = fetchForWrite(queryClient, { ...options, queryFn: () => new Promise<string>(() => {}) })
    const ended = expect(loading).rejects.toThrow()
    await signOut(queryClient)
    await ended
  })
})

test('gleicher Inhalt, unabhängig von Reihenfolge und Leerzeichen am Rand', () => {
  const split = { mode: 'weights', weights: [{ memberId: 'a', weight: 1 }, { memberId: 'b', weight: 2 }] }
  const stored = { weights: [{ weight: 2, memberId: 'b' }, { weight: 1, memberId: 'a' }], mode: 'weights' }
  expect(sameContent({ description: ' Tee ', split }, { split: stored, description: 'Tee' })).toBe(true)
  expect(sameContent({ split }, { split: { ...split, weights: [{ memberId: 'a', weight: 2 }, { memberId: 'b', weight: 1 }] } })).toBe(false)
  expect(sameContent({ amount: 1 }, { amount: '1' })).toBe(false)
})

test('was einmal gesendet wurde, wird weiter gesendet, auch wenn es zurückgenommen ist', () => {
  const changes = new Changes({ amount: 1000, description: 'Tee', payerId: 'a' })
  expect(changes.toSend({ amount: 1000, description: 'Tee', payerId: 'a' })).toEqual({})
  expect(changes.toSend({ amount: 1100, description: 'Tee', payerId: 'a' })).toEqual({ amount: 1100 })
  expect(changes.toSend({ amount: 1000, description: 'Tee', payerId: 'b' })).toEqual({ amount: 1000, payerId: 'b' })
  changes.saved({ amount: 1000, description: 'Tee', payerId: 'b' })
  expect(changes.toSend({ amount: 1000, description: 'Tee', payerId: 'b' })).toEqual({})
})

describe('Fotos unterwegs', () => {
  const files = (...names: string[]) => preparePhotos(names.map((name) => new File(['x'], name, { type: 'image/png' })))
  const target = { hid: 'h', entryId: 'e', title: 'Tee' }
  const setUp = () => {
    const queryClient = createQueryClient()
    queryClient.setQueryData(meQuery.queryKey, anna)
    const queue = photoQueue(queryClient)
    const states = () => queue.items().map(({ name, status }) => `${name} ${status}`)
    return { queryClient, queue, states }
  }
  const leave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

  test('eines nach dem anderen; ein Fehler hält die übrigen nicht auf', async () => {
    const { queue, states } = setUp()
    const ends: ((error?: Error) => void)[] = []
    upload.mockImplementation(() => new Promise<void>((resolve, reject) => ends.push((e) => (e ? reject(e) : resolve()))))
    expect(leave()).toBe(true)
    queue.send(target, files('a', 'b'))
    await vi.waitFor(() => expect(states()).toEqual(['a uploading', 'b waiting']))
    expect(leave()).toBe(false)
    await vi.waitFor(() => expect(ends).toHaveLength(1))
    ends[0]!(new ApiError(0, 'NETWORK_ERROR'))
    await vi.waitFor(() => expect(states()).toEqual(['a failed', 'b uploading']))
    await vi.waitFor(() => expect(ends).toHaveLength(2))
    ends[1]!()
    await vi.waitFor(() => expect(states()).toEqual(['a failed']))
    expect(leave()).toBe(true)
    // A new version of the app would lose it.
    expect(queue.isOpen()).toBe(true)
    queue.retry(queue.items()[0]!.id)
    await vi.waitFor(() => expect(ends).toHaveLength(3))
    expect(upload.mock.calls[2]![0].id).toBe(upload.mock.calls[0]![0].id)
    ends[2]!()
    await vi.waitFor(() => expect(queue.isOpen()).toBe(false))
  })

  test('nach dem Abmelden bleibt nichts, und nichts wird mehr gesendet', async () => {
    const { queryClient, queue, states } = setUp()
    let signal: AbortSignal | undefined
    upload.mockImplementation((request: { signal: AbortSignal }) => {
      signal = request.signal
      return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new ApiError(0, 'ABORTED'))))
    })
    queue.send(target, files('a', 'b'))
    await vi.waitFor(() => expect(states()).toEqual(['a uploading', 'b waiting']))
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1))
    await signOut(queryClient)
    expect(signal!.aborted).toBe(true)
    expect(states()).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(upload).toHaveBeenCalledTimes(1)
  })
})
