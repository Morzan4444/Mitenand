import { QueryObserver, type QueryClient } from '@tanstack/react-query'
import { client } from '../src/api/client'
import { shoppingQuery, type ListItem } from '../src/api/lists'
import { createQueryClient, householdsQuery, meQuery, signIn, signOut, type Household } from '../src/api/queries'
import { lastKnown } from '../src/features/lists/lastKnown'
import { outbox } from '../src/features/lists/outbox'
import type { Change } from '../src/features/lists/overlay'

const DAY = 24 * 60 * 60 * 1000
const milk: ListItem = { id: 'Milch', name: 'Milch', quantity: null, createdAt: '2027-01-01T12:00:00.000Z', checkedAt: null }
const add = (id: string): Change => ({ kind: 'add', id, name: id, quantity: null })
const check = (id: string, checked = true): Change => ({ kind: 'change', id, changes: { checked } })

type Result = { status?: number; code?: string; data?: unknown }
interface Sent {
  request: string
  body: unknown
  user: string
  answer: (result: Result) => void
}
const sent: Sent[] = []
/** What the server answers at once; without it, every test answers by itself. */
let respond: ((request: Omit<Sent, 'answer'>) => Result | 'nothing') | undefined
/** What the GET requests answer; "offline" by default. */
let online = false
let me: { id: string; name: string; email: string } | null = null
let households: Household[] = []
let list: ListItem[] = []

const household = (id: string, status: 'active' | 'movedOut' = 'active'): Household => ({
  ...{ id, name: `WG ${id}`, currency: 'CHF', timezone: 'Europe/Zurich', openSettlements: [] },
  me: { id: `m-${id}`, role: 'member', status },
})
const answerOf = ({ data, status = 200, code }: Result) => ({
  data,
  ...(code && { error: { error: { code } } }),
  response: new Response(null, { status }),
})

type Options = { params: { path: { hid: string } }; body: unknown; headers: Record<string, string>; signal: AbortSignal }
/** Like the browser: one after the other. The one for tests has none. */
function stubLocks() {
  let last: Promise<unknown> = Promise.resolve()
  const request = (_: string, work: () => Promise<unknown>) => (last = last.then(work, work))
  vi.stubGlobal('navigator', Object.create(navigator, { locks: { value: { request } } }))
}
beforeEach(() => {
  stubLocks()
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 1, 12) })
  sent.length = 0
  respond = undefined
  online = false
  me = null
  households = [household('h')]
  list = [milk]
  const write = (method: string) => (path: string, { params, body, headers, signal }: Options) =>
    new Promise((resolve, reject) => {
      const request = `${method} ${path.replace('/api/v1/households/{hid}', params.path.hid)}`
      const entry = { request, body, user: headers['x-acting-user']!, answer: (result: Result) => resolve(answerOf(result)) }
      sent.push(entry)
      signal.addEventListener('abort', () => reject(new Error('aborted')))
      const result = respond?.(entry)
      if (result === 'nothing') reject(new Error('offline'))
      else if (result) entry.answer(result)
    })
  vi.spyOn(client, 'POST').mockImplementation(write('POST') as never)
  vi.spyOn(client, 'PATCH').mockImplementation(write('PATCH') as never)
  vi.spyOn(client, 'GET').mockImplementation((async (path: string) => {
    if (!online) throw new Error('offline')
    if (path === '/api/v1/me') return me ? answerOf({ data: me }) : answerOf({ status: 401, code: 'UNAUTHENTICATED' })
    if (path === '/api/v1/households') return answerOf({ data: households })
    return answerOf({ data: { items: list } })
  }) as never)
})
let people = 0
const newPerson = (name = 'Anna') => ({ id: `${name}${++people}`, name, email: `${name}@example.com` })
const opened: QueryClient[] = []
afterEach(() => {
  // So that no window of an earlier test still sends something.
  vi.unstubAllGlobals()
  for (const queryClient of opened.splice(0)) lastKnown(queryClient).forgetAll('niemand')
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

/** A window on the shopping list. All of them share localStorage, but hear nothing of each other by themselves. */
function openWindow(person: ReturnType<typeof newPerson> | null = null, hid = 'h') {
  const queryClient = createQueryClient()
  opened.push(queryClient)
  const queue = outbox(queryClient)
  const known = lastKnown(queryClient)
  if (person) {
    queryClient.setQueryData(meQuery.queryKey, person)
    queryClient.setQueryData(householdsQuery.queryKey, [household('h'), household('g')])
    queryClient.setQueryData(shoppingQuery(hid).queryKey, list)
  }
  return { queryClient, queue, known, items: () => queryClient.getQueryData(shoppingQuery(hid).queryKey) }
}
/** Shows the pages, so that their data is loaded. */
function show({ queryClient }: ReturnType<typeof openWindow>) {
  for (const query of [meQuery, householdsQuery, shoppingQuery('h')]) {
    new QueryObserver(queryClient, query as never).subscribe(() => {})
  }
}
const keys = () => Object.keys(localStorage).filter((key) => key.startsWith('lists:')).sort()
const operationKeys = () => keys().filter((key) => key.includes(':op:'))
const requests = () => sent.map(({ request, body }) => `${request} ${JSON.stringify(body)}`)
const kinds = (queue: ReturnType<typeof outbox>, hid = 'h') => queue.pending(hid).map(({ kind }) => kind)

const ok = ({ request, body }: Omit<Sent, 'answer'>): Result =>
  request.endsWith('/remove') ? { status: 204 }
  : request.startsWith('POST') ? { data: { item: { ...milk, ...(body as object) } } }
  : { data: { ...milk, checkedAt: milk.createdAt } }

describe('Was mit einer Änderung geschieht, je nach Antwort', () => {
  test.each<[string, Result | 'nothing']>([
    ['keine Antwort', 'nothing'],
    ['500', { status: 500, code: 'INTERNAL_ERROR' }],
    ['502 von einem Proxy', { status: 502 }],
    ['404 von einem Proxy', { status: 404 }],
    ['429', { status: 429, code: 'TOO_MANY_REQUESTS' }],
  ])('%s: bleibt und wird nach 5, 10, 20, 40, 60, 60 s nochmals gesendet', async (_, result) => {
    respond = () => result
    const { queue } = openWindow(newPerson())
    queue.add('h', check('Milch'))
    await wait()
    expect(queue.isStuck()).toBe(true)
    let count = 1
    for (const seconds of [5, 10, 20, 40, 60, 60]) {
      await wait(seconds * 1000 - 1)
      expect(sent).toHaveLength(count)
      await wait(1)
      expect(sent).toHaveLength(++count)
    }
    expect(kinds(queue)).toEqual(['change'])
    expect(queue.failed('h')).toEqual([])
    respond = ok
    await wait(60_000)
    expect(kinds(queue)).toEqual([])
    expect(queue.isStuck()).toBe(false)
    expect(operationKeys()).toEqual([])
  })

  test('antwortet der Server gar nicht, geht es nach 20 s weiter; nach 3 s sieht man, dass etwas wartet', async () => {
    const { queue } = openWindow(newPerson())
    queue.add('h', check('Milch'))
    await wait(2999)
    expect(queue.isStuck()).toBe(false)
    await wait(1)
    expect(queue.isStuck()).toBe(true)
    await wait(25_000)
    expect(sent).toHaveLength(2)
  })

  test('401: bleibt, bis dieselbe Person wieder angemeldet ist; der Stand der Liste nicht', async () => {
    respond = () => ({ status: 401, code: 'UNAUTHENTICATED' })
    const anna = newPerson()
    const { queryClient, queue } = openWindow(anna)
    queue.add('h', check('Milch'))
    await wait()
    expect(queryClient.getQueryData(meQuery.queryKey)).toBeNull()
    expect(keys()).toEqual(operationKeys())
    expect(keys()).toHaveLength(1)
    await wait(120_000)
    expect(sent).toHaveLength(1)
    respond = ok
    await signIn(queryClient, anna)
    await wait()
    expect(sent).toHaveLength(2)
    expect(operationKeys()).toEqual([])
  })

  test('OTHER_USER: bleibt, bis bekannt ist, wer angemeldet ist; ist es dieselbe Person, geht es weiter', async () => {
    respond = () => ({ status: 409, code: 'OTHER_USER' })
    const anna = newPerson()
    const window = openWindow(anna)
    show(window)
    window.queue.add('h', check('Milch'))
    await wait()
    expect(operationKeys()).toHaveLength(1)
    expect(window.queue.failed('h')).toEqual([])
    respond = ok
    online = true
    me = anna
    await wait(5000)
    expect(operationKeys()).toEqual([])
    expect(sent).toHaveLength(2)
  })

  test('404 beim Ändern: verworfen, ohne Hinweis, und Entferntes bleibt entfernt', async () => {
    respond = ({ request }) => (request.startsWith('PATCH') ? { status: 404, code: 'NOT_FOUND' } : ok({ request, body: {}, user: '' }))
    const { queue } = openWindow(newPerson())
    queue.add('h', check('weg'))
    await wait()
    expect([queue.pending('h'), queue.failed('h'), operationKeys()]).toEqual([[], [], []])
    expect(sent).toHaveLength(1)
  })

  test.each<[string, Result]>([
    ['403', { status: 403, code: 'FOREIGN_ORIGIN' }],
    ['400', { status: 400, code: 'VALIDATION_ERROR' }],
    ['409', { status: 409, code: 'LIST_FULL' }],
  ])('%s: verworfen, mit Hinweis, und das Nächste geht trotzdem', async (_, result) => {
    respond = (request) => (JSON.stringify(request.body).includes('Tee') ? result : ok(request))
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('h', check('Milch'))
    await wait()
    expect(sent).toHaveLength(2)
    expect(queue.pending('h')).toEqual([])
    expect(queue.failed('h')).toMatchObject([{ kind: 'add', name: 'Tee', failed: result.code }])
  })

  test('älter als 30 Tage: verworfen, mit Hinweis, ohne es zu senden', async () => {
    respond = () => 'nothing'
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    await wait()
    vi.setSystemTime(Date.now() + 30 * DAY - 60_000)
    queue.add('h', check('Milch'))
    await wait()
    expect(kinds(queue)).toEqual(['add', 'change'])
    const before = sent.length
    respond = ok
    vi.setSystemTime(Date.now() + 120_000)
    await wait(60_000)
    expect(queue.failed('h')).toMatchObject([{ name: 'Tee', failed: 'TOO_OLD' }])
    expect(requests().slice(before)).toEqual(['PATCH h/shopping/{id} {"checked":true}'])
  })

  test('404 beim Hinzufügen: die WG gibt es nicht mehr, von ihr bleibt nichts', async () => {
    respond = () => ({ status: 404, code: 'NOT_FOUND' })
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    await wait()
    expect(queue.failed('h')).toEqual([])
    expect(keys().filter((key) => /:(items|op):h/.test(key))).toEqual([])
  })

  test('ausgezogen: von der WG bleibt nichts auf dem Gerät, von der anderen alles', async () => {
    respond = ({ request }) => (request.includes(' h/') ? { status: 403, code: 'MOVED_OUT' } : 'nothing')
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('h', check('Milch'))
    queue.add('g', add('Reis'))
    await wait()
    expect(keys().filter((key) => key.includes(':h'))).toEqual([expect.stringMatching(/:households$/)])
    expect(localStorage.getItem(keys().find((key) => key.endsWith(':households'))!)).not.toContain('WG h')
    expect(kinds(queue, 'g')).toEqual(['add'])
  })
})

describe('Welche WGs auf dem Gerät bleiben', () => {
  const load = ({ queryClient }: ReturnType<typeof openWindow>) =>
    queryClient.fetchQuery({ ...householdsQuery, staleTime: 0, retry: false }).catch(() => {})
  const ofH = () => keys().filter((key) => /:(items|op):h/.test(key))

  test('nach dem Auszug bringt auch die nächste Antwort auf «me» die Liste nicht zurück', async () => {
    const anna = newPerson()
    const { queryClient, items } = openWindow(anna)
    queryClient.setQueryData(householdsQuery.queryKey, [household('h', 'movedOut'), household('g')])
    expect(items()).toBeUndefined()
    queryClient.setQueryData(meQuery.queryKey, { ...anna })
    expect(ofH()).toEqual([])
  })

  test('auch nicht, wenn es die Warteschlange erfährt und die Liste der WGs nicht geladen werden kann', async () => {
    respond = () => ({ status: 403, code: 'MOVED_OUT' })
    const anna = newPerson()
    const { queryClient, queue, items } = openWindow(anna)
    queue.add('h', add('Tee'))
    await wait(1000)
    expect(items()).toBeUndefined()
    queryClient.setQueryData(meQuery.queryKey, { ...anna })
    expect(ofH()).toEqual([])
  })

  test('eine weitere Antwort auf «me» schreibt nichts Älteres aus dem Cache auf das Gerät', async () => {
    respond = () => ({ status: 403, code: 'MOVED_OUT' })
    const anna = newPerson()
    const { queryClient, queue } = openWindow(anna, 'g')
    queue.add('h', add('Tee'))
    await wait(1000)
    // Another window has stored something newer, of which this one has not heard yet.
    const newer = JSON.stringify({ v: 1, data: [milk, { ...milk, id: 'Tee' }] })
    localStorage.setItem(`lists:${anna.id}:items:g`, newer)
    queryClient.setQueryData(meQuery.queryKey, { ...anna })
    expect(localStorage.getItem(`lists:${anna.id}:items:g`)).toBe(newer)
    expect(localStorage.getItem(`lists:${anna.id}:households`)).not.toContain('WG h')
  })

  test.each([['MOVED_OUT', 403], ['NOT_FOUND', 404]])('sagt es die Antwort auf die Liste selbst (%s), ist alles weg, und sie wird nicht endlos geladen', async (code, status) => {
    respond = () => 'nothing'
    const window = openWindow(newPerson())
    window.queue.add('h', add('Tee'))
    await wait(100)
    vi.mocked(client.GET).mockClear().mockImplementation((async (path: string) => {
      if (path.endsWith('/shopping')) return answerOf({ status, code })
      throw new Error('offline')
    }) as never)
    show(window)
    void window.queryClient.invalidateQueries(shoppingQuery('h'))
    await wait(60_000)
    expect(ofH()).toEqual([])
    expect(window.items()).toBeUndefined()
    expect(vi.mocked(client.GET).mock.calls.filter((call) => String(call[0 as never]).endsWith('/shopping')).length).toBeLessThan(4)
  })

  test('eine alte Liste der WGs löscht nicht, was in einer neuen wartet', async () => {
    respond = () => ({ status: 409, code: 'LIST_FULL' })
    const anna = newPerson()
    const old = openWindow(anna)
    const fresh = openWindow(anna)
    // Asked before joining, answered after.
    let answer = () => {}
    vi.spyOn(client, 'GET').mockImplementationOnce((() =>
      new Promise((resolve) => (answer = () => resolve(answerOf({ data: [household('h'), household('g')] }))))) as never)
    const loading = load(old)
    fresh.queryClient.setQueryData(householdsQuery.queryKey, [household('h'), household('g'), household('neu')])
    fresh.queue.add('neu', add('Tee'))
    await wait(100)
    expect(operationKeys()).toHaveLength(1)
    old.queryClient.setQueryData(meQuery.queryKey, { ...anna })
    expect(operationKeys()).toHaveLength(1)
    answer()
    await loading
    expect(operationKeys()).toHaveLength(1)
    expect(localStorage.getItem(`lists:${anna.id}:households`)).toContain('WG neu')

    // Asked again, the server knows it, or it is really gone.
    online = true
    me = anna
    households = [household('h'), household('g'), household('neu')]
    await load(old)
    expect(operationKeys()).toHaveLength(1)
    households = [household('h')]
    await load(old)
    expect(operationKeys()).toEqual([])
    expect(localStorage.getItem(`lists:${anna.id}:households`)).toBe(JSON.stringify({ v: 1, data: [{ id: 'h', name: 'WG h' }] }))
  })

  test('meldet sich die Person neu an, kommt aus dem Cache keine Liste einer WG zurück, in der sie nicht mehr wohnt', async () => {
    const anna = newPerson()
    const queryClient = createQueryClient()
    opened.push(queryClient)
    // All of this is there before the store of the device hears of it.
    queryClient.setQueryData(meQuery.queryKey, anna)
    queryClient.setQueryData(householdsQuery.queryKey, [household('h', 'movedOut'), household('g')])
    queryClient.setQueryData(shoppingQuery('h').queryKey, list)
    queryClient.setQueryData(shoppingQuery('g').queryKey, list)
    lastKnown(queryClient)
    expect(keys().filter((key) => key.includes(':items:'))).toEqual([`lists:${anna.id}:items:g`])
  })

  test('was beim Öffnen der App nicht mehr genannt wird, ist weg', async () => {
    respond = () => 'nothing'
    const anna = newPerson()
    openWindow(anna).queue.add('h', add('Tee'))
    await wait(100)
    online = true
    me = anna
    households = [household('g')]
    const next = openWindow()
    await next.queryClient.fetchQuery(meQuery)
    await load(next)
    expect(ofH()).toEqual([])
  })

  test('bevor bekannt ist, wer angemeldet ist, zählt keine Antwort', async () => {
    respond = () => 'nothing'
    const anna = newPerson()
    openWindow(anna).queue.add('h', add('Tee'))
    await wait(100)
    const before = keys().map((key) => localStorage.getItem(key))
    const next = openWindow()
    show(next)
    await wait(100)
    expect(next.known.me()).toEqual({ id: anna.id })
    // The connection is back, but these may be the answers for Ben.
    let signedIn = (_: typeof anna) => {}
    vi.mocked(client.GET).mockImplementation((async (path: string) => {
      if (path === '/api/v1/me') return new Promise((resolve) => (signedIn = (data) => resolve(answerOf({ data }))))
      if (path === '/api/v1/households') return answerOf({ data: [household('h', 'movedOut'), household('ben')] })
      return answerOf({ data: { items: [{ ...milk, name: 'Bens Milch' }] } })
    }) as never)
    next.known.reload()
    await wait(2000)
    expect(next.items()).toMatchObject([{ name: 'Bens Milch' }])
    expect(next.queryClient.getQueryData(householdsQuery.queryKey)).toHaveLength(2)
    expect(keys().map((key) => localStorage.getItem(key))).toEqual(before)
    signedIn(anna)
    await wait()
    expect(localStorage.getItem(`lists:${anna.id}:households`)).toContain('WG ben')
    expect(ofH()).toEqual([])
  })
})

describe('Reihenfolge', () => {
  test('eine Anfrage nach der anderen, auch wenn die Uhr zurückgestellt wird', async () => {
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    vi.setSystemTime(Date.now() - DAY)
    queue.add('h', check('Tee'))
    queue.add('h', check('Tee', false))
    for (let i = 0; i < 3; i++) {
      await wait()
      expect(sent).toHaveLength(i + 1)
      sent[i]!.answer(ok(sent[i]!))
    }
    await wait()
    expect(sent.map(({ body }) => body)).toEqual([{ id: 'Tee', name: 'Tee', quantity: null }, { checked: true }, { checked: false }])
  })

  test('kommt etwas durch, beginnt das Warten wieder bei 5 s', async () => {
    respond = () => 'nothing'
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('h', add('Brot'))
    await wait(5000)
    expect(sent).toHaveLength(2)
    respond = (request) => ((request.body as { id: string }).id === 'Tee' ? ok(request) : 'nothing')
    await wait(10_000)
    expect(sent).toHaveLength(4)
    await wait(5000)
    expect(sent).toHaveLength(5)
  })

  test('eine Antwort auf die Liste von vorher ersetzt nicht, was inzwischen bestätigt ist', async () => {
    respond = ok
    const { queryClient, queue, items } = openWindow(newPerson())
    let answer = () => {}
    vi.mocked(client.GET).mockImplementationOnce((() =>
      new Promise((resolve) => (answer = () => resolve(answerOf({ data: { items: [milk] } }))))) as never)
    new QueryObserver(queryClient, shoppingQuery('h')).subscribe(() => {})
    void queryClient.refetchQueries(shoppingQuery('h'))
    await wait()
    queue.add('h', add('Tee'))
    await wait(100)
    answer()
    await wait(100)
    expect(items()).toMatchObject([{ id: 'Milch' }, { id: 'Tee' }])
  })

  test('ein Problem des Servers mit einer WG hält die andere nicht auf, ihre eigenen Änderungen schon', async () => {
    respond = (request) => (request.request.includes(' h/') ? { status: 500, code: 'INTERNAL_ERROR' } : ok(request))
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('h', check('Tee'))
    queue.add('g', add('Reis'))
    await wait()
    expect([kinds(queue), kinds(queue, 'g')]).toEqual([['add', 'change'], []])
    expect(sent.filter(({ request }) => request.startsWith('PATCH'))).toEqual([])
  })

  test('sofort nochmals bei «online» und wenn das Fenster wieder sichtbar wird', async () => {
    respond = () => 'nothing'
    const { queue } = openWindow(newPerson())
    queue.add('h', check('Milch'))
    await wait()
    window.dispatchEvent(new Event('online'))
    await wait()
    expect(sent).toHaveLength(2)
    document.dispatchEvent(new Event('visibilitychange'))
    await wait()
    expect(sent).toHaveLength(3)
  })
})

describe('Zwei Fenster', () => {
  /** What the browser tells the other windows, a little late. */
  const tell = (key: string | null = null) => window.dispatchEvent(new StorageEvent('storage', { key }))

  test.each([['mit navigator.locks', true], ['ohne', false]])('%s: senden nichts doppelt und nie gleichzeitig', async (_, hasLocks) => {
    if (!hasLocks) vi.unstubAllGlobals()
    const anna = newPerson()
    const first = openWindow(anna)
    const second = openWindow(anna)
    first.queue.add('h', add('Tee'))
    first.queue.add('h', check('Tee'))
    second.queue.add('h', add('Reis'))
    tell()
    window.dispatchEvent(new Event('online'))
    expect(kinds(second.queue)).toEqual(['add', 'change', 'add'])
    for (let i = 0; i < 3; i++) {
      await wait(100)
      expect(sent).toHaveLength(i + 1)
      await wait(2000)
      expect(sent).toHaveLength(i + 1)
      sent[i]!.answer(ok(sent[i]!))
    }
    await wait(120_000)
    expect(sent).toHaveLength(3)
    expect(keys().filter((key) => /:op:|sender/.test(key))).toEqual([])
  })

  test('wird das sendende Fenster ohne Schlösser geschlossen, übernimmt das andere', async () => {
    vi.unstubAllGlobals()
    const anna = newPerson()
    const first = openWindow(anna)
    localStorage.setItem('lists:sender', JSON.stringify({ id: 'geschlossen', until: Date.now() + 30_000 }))
    first.queue.add('h', add('Tee'))
    await wait(29_000)
    expect(sent).toHaveLength(0)
    await wait(3000)
    expect(sent).toHaveLength(1)
  })

  const note = (left = 30_000) => localStorage.setItem('lists:sender', JSON.stringify({ id: 'anderes', until: Date.now() + left }))

  test('ohne Schlösser: beginnen zwei im selben Moment, sendet nur das, dessen Zettel stehen bleibt', async () => {
    vi.unstubAllGlobals()
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    note()
    await wait(1000)
    expect(sent).toHaveLength(0)
  })

  test('ohne Schlösser: auch wenn der andere Zettel erst einen Augenblick später kommt', async () => {
    vi.unstubAllGlobals()
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    await wait(20)
    note()
    await wait(1000)
    expect(sent).toHaveLength(0)
  })

  test('ohne Schlösser: ein Zettel, der nach einer Umstellung der Uhr zu lange gilt, zählt nicht', async () => {
    vi.unstubAllGlobals()
    const { queue } = openWindow(newPerson())
    note(60 * 60 * 1000)
    queue.add('h', add('Tee'))
    await wait(100)
    expect(sent).toHaveLength(1)
  })

  test('ohne Schlösser: hat inzwischen ein anderes übernommen, sendet das erste nicht weiter', async () => {
    vi.unstubAllGlobals()
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('h', add('Brot'))
    await wait(100)
    expect(sent).toHaveLength(1)
    note()
    sent[0]!.answer(ok(sent[0]!))
    await wait(20_000)
    expect(sent).toHaveLength(1)
    expect(localStorage.getItem('lists:sender')).toContain('anderes')
    await wait(20_000)
    expect(sent).toHaveLength(2)
  })

  test('was ein anderes Fenster hinterlässt und nicht mehr sendet, sendet dieses nach 5 s', async () => {
    const anna = newPerson()
    openWindow(anna)
    const operation = { opId: 'x', at: Date.now(), ...check('Milch') }
    const key = `lists:${anna.id}:op:h:x`
    localStorage.setItem(key, JSON.stringify({ v: 1, data: operation }))
    tell(key)
    await wait(4999)
    expect(sent).toHaveLength(0)
    await wait(1)
    expect(sent).toHaveLength(1)
  })

  test('wusste das andere noch nicht, dass ein Eintrag abgelehnt wurde, kommt seine Änderung zum abgelehnten', async () => {
    respond = ({ request }) => (request.startsWith('PATCH') ? { status: 404, code: 'NOT_FOUND' } : { status: 409, code: 'LIST_FULL' })
    const anna = newPerson()
    const first = openWindow(anna)
    const second = openWindow(anna)
    first.queue.add('h', add('Te'))
    await wait(100)
    second.queue.add('h', { kind: 'change', id: 'Te', changes: { name: 'Tee' } })
    await wait(100)
    expect(second.queue.pending('h')).toEqual([])
    expect(second.queue.failed('h')).toMatchObject([{ kind: 'add', id: 'Te', name: 'Tee', failed: 'LIST_FULL' }])
  })

  test('eine Antwort von vorher ersetzt nicht, was ein anderes Fenster bestätigt bekam', async () => {
    respond = ok
    const anna = newPerson()
    const first = openWindow(anna)
    const second = openWindow(anna)
    show(second)
    let answer = () => {}
    vi.spyOn(client, 'GET').mockImplementationOnce((() =>
      new Promise((resolve) => (answer = () => resolve(answerOf({ data: { items: [milk] } }))))) as never)
    void second.queryClient.refetchQueries(shoppingQuery('h'))
    first.queue.add('h', add('Tee'))
    await wait(100)
    tell(keys().find((key) => key.endsWith(':items:h')))
    answer()
    await wait(100)
    expect(second.items()).toMatchObject([{ id: 'Milch' }, { id: 'Tee' }])
    // Cancelled, so it is loaded again.
    online = true
    me = anna
    list = [milk, { ...milk, id: 'Tee' }, { ...milk, id: 'Neues' }]
    await wait(1000)
    expect(second.items()).toHaveLength(3)
  })

  test('was ein Fenster bestätigt bekommt, springt im anderen nicht zurück', async () => {
    respond = ok
    const anna = newPerson()
    const first = openWindow(anna)
    const second = openWindow(anna)
    first.queue.add('h', add('Tee'))
    await wait(100)
    expect(second.items()).toEqual([milk])
    tell(keys().find((key) => key.endsWith(':items:h')))
    expect(second.items()).toMatchObject([{ id: 'Milch' }, { id: 'Tee' }])
  })
})

describe('Der Speicher des Geräts', () => {
  test('ist er voll oder gesperrt, läuft alles im Speicher des Fensters weiter', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('voll', 'QuotaExceededError')
    })
    const { queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('h', check('Tee'))
    await wait(100)
    expect(kinds(queue)).toEqual(['add', 'change'])
    expect(keys()).toEqual([])
    expect(queue.isOpen()).toBe(true)
    sent[0]!.answer(ok(sent[0]!))
    await wait()
    sent[1]!.answer(ok(sent[1]!))
    await wait()
    expect([kinds(queue), queue.isOpen()]).toEqual([[], false])
    setItem.mockRestore()
  })

  test('was ein anderes Fenster danach speichern konnte, gilt', async () => {
    const anna = newPerson()
    const { queryClient, known } = openWindow(anna)
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('voll', 'QuotaExceededError')
    })
    queryClient.setQueryData(shoppingQuery('h').queryKey, [])
    setItem.mockRestore()
    expect(known.store.items('h')).toEqual([])
    const key = `lists:${anna.id}:items:h`
    localStorage.setItem(key, JSON.stringify({ v: 1, data: [milk] }))
    window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(known.store.items('h')).toEqual([milk])
  })

  test('auch wenn schon der Zugriff darauf scheitert', async () => {
    vi.stubGlobal('localStorage', undefined)
    respond = ok
    const { queue, items } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    await wait(100)
    expect(kinds(queue)).toEqual([])
    expect(items()).toMatchObject([{ id: 'Milch' }, { id: 'Tee' }])
  })

  test('enthält keine E-Mail-Adresse, keinen Namen einer Person und kein Geld', async () => {
    const anna = newPerson()
    list = [{ ...milk, addedBy: 'm', addedByName: 'Berta', checkedByName: 'Carl' } as ListItem]
    openWindow(anna)
    expect(Object.fromEntries(keys().map((key) => [key.replace(anna.id, 'id'), JSON.parse(localStorage.getItem(key)!).data]))).toEqual({
      'lists:id:me': {},
      'lists:id:households': [{ id: 'h', name: 'WG h' }, { id: 'g', name: 'WG g' }],
      'lists:id:items:h': [milk],
    })
  })

  test('Unlesbares wird übergangen und entfernt', async () => {
    respond = () => 'nothing'
    const anna = newPerson()
    openWindow(anna).queue.add('h', add('Tee'))
    await wait()
    const [operation] = operationKeys()
    const good = JSON.parse(localStorage.getItem(operation!)!)
    const put = (name: string, text: string) => localStorage.setItem(`lists:${anna.id}:op:h:${name}`, text)
    const bad = (name: string, changes: object) => put(name, JSON.stringify({ ...good, data: { ...good.data, opId: name, ...changes } }))
    put('kein-json', '{')
    put('null', 'null')
    put('alt', JSON.stringify({ ...good, v: 0 }))
    bad('zeit', { at: 1e300 })
    bad('name', { name: 5 })
    bad('art', { kind: 'etwas' })
    bad('ids', { kind: 'remove', ids: 'x' })
    bad('aenderung', { kind: 'change', changes: { checked: 'ja' } })
    localStorage.setItem(`lists:${anna.id}:items:h`, JSON.stringify({ v: 1, data: [{ ...milk, createdAt: 'gestern' }] }))
    localStorage.setItem(`lists:${anna.id}:households`, '[]')

    const window = openWindow()
    show(window)
    await wait()
    expect(window.known.me()).toEqual({ id: anna.id })
    expect(window.known.items('h')).toBeUndefined()
    expect(window.known.households()).toBeUndefined()
    expect(kinds(window.queue)).toEqual(['add'])
    expect(keys()).toEqual([`lists:${anna.id}:me`, operation].sort())
  })
})

describe('Schlüssel, die nicht von der App stammen', () => {
  test('werden entfernt und halten nichts auf', async () => {
    const anna = newPerson()
    const { queue } = openWindow(anna)
    respond = (request) => (sent.length > 50 ? 'nothing' : ok(request))
    const data = { opId: 'x', at: Date.now(), ...check('Milch') }
    const bad = ['op:h:x:y', 'op:h', 'op::x', 'op:h:anders', 'items:h:x', 'me:x', 'etwas', ''].map((name) => `lists:${anna.id}:${name}`)
    bad.push('lists:', 'lists:x', 'lists::me')
    bad.forEach((key) => localStorage.setItem(key, JSON.stringify({ v: 1, data })))
    queue.add('h', check('Milch'))
    await wait(100)
    expect(sent).toHaveLength(1)
    expect(keys().filter((key) => bad.includes(key))).toEqual([])
  })

  test('lässt sich eine Änderung nicht löschen, wird sie nicht ohne Pause wiederholt', async () => {
    const { queue } = openWindow(newPerson())
    respond = (request) => (sent.length > 50 ? 'nothing' : ok(request))
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('gesperrt')
    })
    queue.add('h', check('Milch'))
    await wait(4000)
    expect(sent).toHaveLength(1)
  })
})

describe('Ohne Verbindung geöffnet', () => {
  /** Anna was here with a connection and has closed the app. */
  async function annaWasHere() {
    const anna = newPerson()
    respond = () => 'nothing'
    const { queue } = openWindow(anna)
    queue.add('h', check('Milch'))
    await wait()
    return anna
  }

  test('steht der letzte Stand sofort da, und mit der Verbindung kommt alles an', async () => {
    const anna = await annaWasHere()
    const window = openWindow()
    show(window)
    await wait()
    expect(window.known.me()).toEqual({ id: anna.id })
    expect(window.known.households()).toMatchObject([{ id: 'h' }, { id: 'g' }])
    expect(window.known.items('h')).toEqual([milk])
    expect(kinds(window.queue)).toEqual(['change'])
    // The query itself stays honest.
    expect(window.queryClient.getQueryData(householdsQuery.queryKey)).toBeUndefined()

    online = true
    me = anna
    respond = ok
    globalThis.dispatchEvent(new Event('online'))
    await wait(5000)
    expect(window.known.me()).toBeUndefined()
    expect(window.queryClient.getQueryData(meQuery.queryKey)).toEqual(anna)
    expect(kinds(window.queue)).toEqual([])
    expect(sent.at(-1)!.user).toBe(anna.id)
  })

  test.each<[string, Result]>([
    ['429', { status: 429, code: 'TOO_MANY_REQUESTS' }],
    ['408', { status: 408, code: 'REQUEST_TIMEOUT' }],
    ['404 von einem Proxy', { status: 404 }],
  ])('%s sagt nichts über die Liste: der letzte Stand bleibt', async (_, result) => {
    const anna = await annaWasHere()
    const window = openWindow()
    show(window)
    await wait(5000)
    vi.mocked(client.GET).mockImplementation((async () => answerOf(result)) as never)
    void window.queryClient.refetchQueries({ type: 'active' })
    await wait(5000)
    expect(window.known.me()).toEqual({ id: anna.id })
    expect(window.known.items('h')).toEqual([milk])
  })

  test('kommt ein Fenster ohne Verbindung wieder und hört erst jetzt von einer neuen Anmeldung, zeigt es deren Stand', async () => {
    const window = openWindow(await annaWasHere())
    show(window)
    const { known } = window
    // What the other window has left.
    const ben = newPerson('Ben')
    localStorage.clear()
    localStorage.setItem(`lists:${ben.id}:me`, JSON.stringify({ v: 1, data: {} }))
    new BroadcastChannel('session').postMessage('changed')
    vi.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(keys()).toContain(`lists:${ben.id}:me`)
    expect(known.me()).toEqual({ id: ben.id })
  })

  test('ist nicht klar, wer zuletzt da war, öffnet sich nichts', async () => {
    await annaWasHere()
    localStorage.setItem('lists:jemand:me', JSON.stringify({ v: 1, data: {} }))
    const window = openWindow()
    show(window)
    await wait(10_000)
    expect(window.known.me()).toBeUndefined()
    expect(window.known.items('h')).toBeUndefined()
  })

  test('endet die Sitzung, steht auch in diesem Fenster nichts mehr da', async () => {
    await annaWasHere()
    const window = openWindow()
    show(window)
    await wait()
    expect(window.known.items('h')).toEqual([milk])
    await signOut(window.queryClient)
    expect([window.known.me(), window.known.households(), window.known.items('h')]).toEqual([undefined, undefined, undefined])
  })

  test('hängen die Anfragen nur, dauert es 3 Sekunden', async () => {
    const anna = await annaWasHere()
    vi.spyOn(client, 'GET').mockImplementation((() => new Promise(() => {})) as never)
    const window = openWindow()
    show(window)
    await wait(2999)
    expect(window.known.me()).toBeUndefined()
    await wait(1)
    expect(window.known.me()).toEqual({ id: anna.id })
  })

  test('gehört die Sitzung inzwischen jemand anderem, bleibt von Anna nichts, und nichts wird als Ben gesendet', async () => {
    const anna = await annaWasHere()
    const window = openWindow()
    show(window)
    await wait()
    const ben = newPerson('Ben')
    online = true
    me = ben
    respond = ({ user }) => (user === ben.id ? ok({ request: '', body: {}, user }) : { status: 409, code: 'OTHER_USER' })
    globalThis.dispatchEvent(new Event('online'))
    await wait(120_000)
    expect(window.queryClient.getQueryData(meQuery.queryKey)).toEqual(ben)
    expect(keys().filter((key) => key.includes(anna.id))).toEqual([])
    expect(sent.filter(({ user }) => user !== anna.id)).toEqual([])
    expect(window.queue.pending('h')).toEqual([])
  })

  test('nach dem Ende der Sitzung öffnet sich nichts mehr', async () => {
    const anna = await annaWasHere()
    const first = openWindow()
    show(first)
    online = true
    respond = () => ({ status: 401, code: 'UNAUTHENTICATED' })
    await wait(5000)
    expect(first.queryClient.getQueryData(meQuery.queryKey)).toBeNull()
    online = false
    const second = openWindow()
    show(second)
    await wait(10_000)
    expect(second.known.me()).toBeUndefined()
    expect(keys()).toEqual(operationKeys())
    expect(keys()[0]).toContain(anna.id)
  })
})

describe('Wechsel der Person', () => {
  test('Abmelden löscht alles, auch wenn gerade gesendet wird und die Antwort erst danach kommt', async () => {
    const { queryClient, queue, known } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('h', add('Reis'))
    await wait(100)
    expect(queue.unsaved()).toBe(2)
    await signOut(queryClient)
    known.forgetAll('niemand')
    sent[0]!.answer(ok(sent[0]!))
    await wait(120_000)
    expect(keys()).toEqual([])
    expect(sent).toHaveLength(1)
  })

  test('meldet sich jemand anderes an, bleibt nichts von der vorherigen Person', async () => {
    const anna = newPerson()
    const { queryClient, queue } = openWindow(anna)
    queue.add('h', add('Tee'))
    await wait(100)
    const ben = newPerson('Ben')
    await signIn(queryClient, ben)
    sent[0]!.answer(ok(sent[0]!))
    await wait(120_000)
    expect(keys()).toEqual([`lists:${ben.id}:me`])
    expect(sent).toHaveLength(1)
  })

  test('kommt die Antwort an Anna erst, wenn Ben schon seine Liste sieht, gelangt nichts davon zu ihm', async () => {
    const bens = [{ ...milk, id: 'Bens Brot', name: 'Bens Brot' }]
    const late: [string, Result][] = [
      ['bestätigt', { data: { item: { ...milk, id: 'Tee', name: 'Tee' } } }],
      ['abgelehnt', { status: 409, code: 'LIST_FULL' }],
    ]
    for (const [name, result] of late) {
      const { queryClient, queue, items } = openWindow(newPerson())
      queue.add('h', add('Tee'))
      await wait(100)
      const ben = newPerson('Ben')
      // Already here, but not yet looked at when the person changes.
      sent.at(-1)!.answer(result)
      queryClient.setQueryData(meQuery.queryKey, ben)
      queryClient.setQueryData(householdsQuery.queryKey, [household('h')])
      queryClient.setQueryData(shoppingQuery('h').queryKey, bens)
      await wait(1000)
      expect(items(), name).toEqual(bens)
      expect(keys(), name).toEqual([`lists:${ben.id}:households`, `lists:${ben.id}:items:h`, `lists:${ben.id}:me`])
      expect(JSON.parse(localStorage.getItem(`lists:${ben.id}:items:h`)!).data, name).toEqual(bens)
      expect(queue.isStuck(), name).toBe(false)
    }
  })

  test('auch nicht, wenn die Person wechselt, während die bestätigte Änderung in die Liste kommt', async () => {
    const { queryClient, queue, items } = openWindow(newPerson())
    const bens = [{ ...milk, id: 'Bens Brot', name: 'Bens Brot' }]
    queue.add('h', add('Tee'))
    await wait(100)
    vi.spyOn(queryClient, 'cancelQueries').mockImplementationOnce(async () => {
      queryClient.setQueryData(meQuery.queryKey, newPerson('Ben'))
      queryClient.setQueryData(shoppingQuery('h').queryKey, bens)
    })
    sent[0]!.answer(ok(sent[0]!))
    await wait(1000)
    expect(items()).toEqual(bens)
    expect(localStorage.getItem(keys().find((key) => key.endsWith(':items:h'))!)).not.toContain('Tee')
  })

  test('eine Anfrage von Anna, die hängt, hält Ben nicht auf', async () => {
    const { queryClient, queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    await wait(100)
    const ben = newPerson('Ben')
    await signIn(queryClient, ben)
    queue.add('h', add('Brot'))
    await wait(100)
    expect(sent.map(({ user, body }) => [user, (body as { id: string }).id])).toEqual([[expect.stringMatching(/^Anna/), 'Tee'], [ben.id, 'Brot']])
  })

  test('hört ein Fenster erst später vom Abmelden, bleibt, was seither dazugekommen ist', async () => {
    respond = () => 'nothing'
    const anna = newPerson()
    const late = openWindow(anna)
    const other = openWindow(anna)
    other.queue.add('h', add('alt'))
    await wait(100)
    const [old] = operationKeys()
    const written = localStorage.getItem(old!)!
    const at = Date.now()
    await signOut(other.queryClient)
    other.known.forgetAll(anna.id)
    expect(keys()).toEqual([])
    // Written by the late window just before it heard of it.
    localStorage.setItem(old!, written)
    await wait(1000)
    await signIn(other.queryClient, anna)
    other.queue.add('h', add('neu'))
    await wait(100)
    expect(operationKeys()).toHaveLength(2)
    late.known.onSignedOutElsewhere({ user: anna.id, at })
    expect(operationKeys().map((key) => JSON.parse(localStorage.getItem(key)!).data.id)).toEqual(['neu'])
    expect(keys()).toContain(`lists:${anna.id}:me`)

    await signOut(other.queryClient)
    other.known.forgetAll(anna.id)
    const ben = newPerson('Ben')
    await signIn(other.queryClient, ben)
    other.queue.add('h', add('Bens Tee'))
    await wait(100)
    late.known.onSignedOutElsewhere({ user: anna.id, at: Date.now() })
    expect(keys()).toEqual([`lists:${ben.id}:me`, expect.stringContaining(`lists:${ben.id}:op:h:`)])
  })

  /** A message of another window, which arrives only with real timers. */
  async function hear(message: unknown) {
    vi.useRealTimers()
    new BroadcastChannel('session').postMessage(message)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  test('meldet sich in einem anderen Fenster jemand ab, geht auch, was dieses noch geschrieben hat', async () => {
    respond = () => 'nothing'
    const anna = newPerson()
    openWindow(anna).queue.add('h', add('Tee'))
    await wait()
    expect(operationKeys()).toHaveLength(1)
    await hear({ signedOut: { user: anna.id, at: Date.now() } })
    expect(operationKeys()).toEqual([])
  })

  test('ist dieselbe Person in einem anderen Fenster neu angemeldet, bleibt deren Stand', async () => {
    const anna = newPerson()
    const { known } = openWindow(anna)
    const stored = keys()
    await hear('changed')
    expect(known.store.user).toBeUndefined()
    expect(keys()).toEqual(stored)
  })

  test('nach dem Abmelden in einem anderen Fenster schreibt dieses keine Liste mehr', async () => {
    const { queryClient } = openWindow(newPerson())
    localStorage.clear()
    queryClient.setQueryData(shoppingQuery('h').queryKey, [milk])
    queryClient.setQueryData(householdsQuery.queryKey, [household('h')])
    expect(keys()).toEqual([])
  })

  test('nennt der Server die WG nicht mehr, geht auf dem Gerät auch, was dafür wartet', async () => {
    respond = () => 'nothing'
    const { queryClient, queue } = openWindow(newPerson())
    queue.add('h', add('Tee'))
    queue.add('g', add('Reis'))
    await wait()
    queryClient.setQueryData(householdsQuery.queryKey, [household('h', 'movedOut'), household('g')])
    expect([kinds(queue), kinds(queue, 'g')]).toEqual([[], ['add']])
    expect(keys().filter((key) => key.includes(':h:') || key.endsWith(':h'))).toEqual([])
  })

  test('was nicht hinzugefügt werden konnte, ist nach dem Neuladen noch gemeldet und zählt vor dem Abmelden', async () => {
    respond = () => ({ status: 409, code: 'LIST_FULL' })
    const anna = newPerson()
    openWindow(anna).queue.add('h', add('Tee'))
    await wait(100)
    const { queue } = openWindow(anna)
    expect(queue.failed('h')).toMatchObject([{ name: 'Tee', failed: 'LIST_FULL' }])
    expect(queue.unsaved()).toBe(1)
    queue.dismiss(queue.failed('h'))
    expect(operationKeys()).toEqual([])
  })
})

describe('Eine Antwort auf «me», die von vorher ist', () => {
  /** Holds back the first answer to `me`; everything after it is answered as usual. */
  function holdMe(person: typeof me) {
    let answer = () => {}
    const answers = vi.mocked(client.GET).getMockImplementation() as unknown as (path: string) => Promise<unknown>
    let isFirst = true
    vi.mocked(client.GET).mockImplementation(((path: string) => {
      if (path !== '/api/v1/me' || !isFirst) return answers(path)
      isFirst = false
      return new Promise((resolve) => {
        answer = () => resolve(person ? answerOf({ data: person }) : answerOf({ status: 401, code: 'UNAUTHENTICATED' }))
      })
    }) as never)
    return () => answer()
  }
  const asked = () => vi.mocked(client.GET).mock.calls.filter((call) => call[0 as never] === '/api/v1/me').length
  const signOutIn = async ({ queryClient, known }: ReturnType<typeof openWindow>, id: string) => {
    await signOut(queryClient)
    known.forgetAll(id)
  }
  const nothingOpens = async () => {
    online = false
    const later = openWindow()
    show(later)
    await wait(10_000)
    expect([later.known.me(), later.known.items('h')]).toEqual([undefined, undefined])
  }

  test('bringt nach dem Abmelden in einem anderen Fenster nichts zurück', async () => {
    const anna = newPerson()
    const other = openWindow(anna)
    const answer = holdMe(anna)
    online = true
    const late = openWindow()
    show(late)
    await wait()
    await signOutIn(other, anna.id)
    answer()
    await wait(1000)
    expect(late.queryClient.getQueryData(meQuery.queryKey)).toBeNull()
    expect(asked()).toBe(2)
    expect(Object.keys(localStorage)).toEqual([])
    await nothingOpens()
  })

  test('auch nicht in einem Fenster, das die Person schon kennt', async () => {
    const anna = newPerson()
    const other = openWindow(anna)
    const late = openWindow(anna)
    await signOutIn(other, anna.id)
    // For example the answer to a new name.
    late.queryClient.setQueryData(meQuery.queryKey, { ...anna, name: 'Anna B.' })
    late.queryClient.setQueryData(shoppingQuery('h').queryKey, [milk])
    expect(Object.keys(localStorage)).toEqual([])
    await nothingOpens()
  })

  test.each([['kennt', true], ['noch nicht kennt', false]])('löscht nichts von Ben, wenn das Fenster Anna %s', async (_, isKnown) => {
    const anna = newPerson()
    const ben = newPerson('Ben')
    const other = openWindow(anna)
    const late = openWindow(isKnown ? anna : null)
    const answer = holdMe(anna)
    if (!isKnown) show(late)
    await wait()
    await signOutIn(other, anna.id)
    await signIn(other.queryClient, ben)
    other.queryClient.setQueryData(shoppingQuery('h').queryKey, [milk])
    respond = () => 'nothing'
    other.queue.add('h', add('Bens Tee'))
    await wait(100)
    const bens = keys()
    expect(bens).toHaveLength(3)
    if (isKnown) late.queryClient.setQueryData(meQuery.queryKey, { ...anna })
    else {
      online = true
      me = ben
      answer()
      await wait(100)
      expect(late.queryClient.getQueryData(meQuery.queryKey)).toEqual(ben)
      expect(asked()).toBe(2)
    }
    expect(keys()).toEqual(expect.arrayContaining(bens))
    expect(keys().filter((key) => key.includes(anna.id))).toEqual([])
  })

  test('auch wenn sich Ben anmeldet, ohne dass sich Anna abgemeldet hat', async () => {
    const anna = newPerson()
    const ben = newPerson('Ben')
    const other = openWindow(anna)
    const answer = holdMe(anna)
    const late = openWindow()
    show(late)
    await wait()
    await signIn(other.queryClient, ben)
    online = true
    me = ben
    answer()
    await wait(100)
    expect(late.queryClient.getQueryData(meQuery.queryKey)).toEqual(ben)
    expect(keys().filter((key) => key.includes(anna.id))).toEqual([])
  })

  test('«niemand ist angemeldet» löscht nicht die Liste von Ben, der es inzwischen ist', async () => {
    const answer = holdMe(null)
    const late = openWindow()
    show(late)
    await wait()
    const ben = newPerson('Ben')
    const other = openWindow()
    await signIn(other.queryClient, ben)
    other.queryClient.setQueryData(shoppingQuery('h').queryKey, [milk])
    online = true
    me = ben
    answer()
    await wait(100)
    expect(late.queryClient.getQueryData(meQuery.queryKey)).toEqual(ben)
    expect(keys()).toContain(`lists:${ben.id}:items:h`)
  })

  test('sonst wird nur einmal gefragt: beim Öffnen, beim Auffrischen und wenn der Speicher gesperrt ist', async () => {
    online = true
    me = newPerson()
    const first = openWindow()
    show(first)
    await wait(100)
    expect(asked()).toBe(1)
    const mark = localStorage.getItem('session')
    expect(mark).toBeTruthy()
    const second = openWindow()
    show(second)
    await wait(100)
    expect(asked()).toBe(2)
    expect(localStorage.getItem('session')).toBe(mark)
    void first.queryClient.refetchQueries(meQuery)
    void second.queryClient.refetchQueries(meQuery)
    await wait(1000)
    expect(asked()).toBe(4)
    expect(first.items()).toEqual([milk])

    await signOutIn(first, me.id)
    await signIn(first.queryClient, me)
    await wait(100)
    expect(keys()).toContain(`lists:${me.id}:me`)
    void second.queryClient.refetchQueries(meQuery)
    await wait(60_000)
    expect(asked()).toBe(5)

    vi.stubGlobal('localStorage', undefined)
    const blocked = openWindow()
    show(blocked)
    await wait(60_000)
    expect(asked()).toBe(6)
    expect(blocked.queryClient.getQueryData(meQuery.queryKey)).toEqual(me)
  })

  test('öffnen zwei Fenster gleichzeitig, fragt keines endlos', async () => {
    online = true
    me = newPerson()
    const windows = [openWindow(), openWindow()]
    windows.forEach(show)
    await wait(60_000)
    expect(asked()).toBeLessThanOrEqual(3)
    for (const { queryClient, items } of windows) {
      expect(queryClient.getQueryData(meQuery.queryKey)).toEqual(me)
      expect(items()).toEqual([milk])
    }
  })
})
