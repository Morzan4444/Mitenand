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
  for (const queryClient of opened.splice(0)) lastKnown(queryClient).forgetAll()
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
    known.forgetAll()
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
