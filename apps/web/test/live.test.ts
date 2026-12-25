import { QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { useLive } from '../src/api/live'
import { shoppingQuery, tasksQuery } from '../src/api/lists'
import { balancesQuery } from '../src/api/money'
import { createQueryClient, householdsQuery, meQuery, refreshSoon } from '../src/api/queries'

/** What the browser does by itself is left out: every test says what happens. */
class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2
  static all: FakeEventSource[] = []
  readyState = 0
  constructor(readonly url: string) {
    super()
    FakeEventSource.all.push(this)
  }
  close() {
    this.readyState = FakeEventSource.CLOSED
  }
  opens() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }
  says(event: string, data: string) {
    this.dispatchEvent(new MessageEvent(event, { data }))
  }
  /** `refused`: any answer but a stream. Otherwise the browser would connect again by itself. */
  fails(refused = false) {
    this.readyState = refused ? FakeEventSource.CLOSED : 0
    this.dispatchEvent(new Event('error'))
  }
}
const sources = () => FakeEventSource.all
const latest = () => sources().at(-1)!
const openOnes = () => sources().filter(({ readyState }) => readyState !== FakeEventSource.CLOSED)

let visibility = 'visible'
function show(state: 'visible' | 'hidden') {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
}

const loads: string[] = []
let answer = () => Promise.resolve()

/** A window with everything on the screen. */
function openWindow(hid: string | undefined = 'h') {
  const queryClient = createQueryClient()
  const show = (queryKey: readonly unknown[]) => {
    queryClient.setQueryData(queryKey, [])
    const queryFn = async () => {
      loads.push(String(queryKey.at(-1)))
      await answer()
      return []
    }
    new QueryObserver(queryClient, { queryKey, queryFn, staleTime: Infinity, refetchOnWindowFocus: false }).subscribe(() => {})
  }
  const queries = [meQuery, householdsQuery, shoppingQuery('h'), tasksQuery('h'), balancesQuery('h')]
  queries.forEach(({ queryKey }) => show(queryKey))
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: queryClient }, children)
  return renderHook(({ hid }) => useLive(hid), { wrapper, initialProps: { hid: hid as string | undefined } })
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** What was loaded since the last call, once everything has settled. */
async function loaded() {
  await wait(1000)
  return loads.splice(0).sort()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState)
  FakeEventSource.all = []
  visibility = 'visible'
  answer = () => Promise.resolve()
  loads.length = 0
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('jedes Öffnen lädt beide Listen, ein Ereignis nur seine; Geld nie', async () => {
  openWindow()
  expect(latest().url).toBe('/api/v1/households/h/events')
  latest().opens()
  expect(await loaded()).toEqual(['shopping', 'tasks'])
  latest().says('change', 'shopping')
  expect(await loaded()).toEqual(['shopping'])
  latest().says('change', 'tasks')
  expect(await loaded()).toEqual(['tasks'])
  latest().says('change', 'all')
  expect(await loaded()).toEqual(['shopping', 'tasks'])
  latest().says('change', 'etwas Neues')
  expect(await loaded()).toEqual([])
})

test('viele Ereignisse kurz nacheinander laden einmal', async () => {
  openWindow()
  latest().opens()
  await loaded()
  for (let i = 0; i < 20; i++) latest().says('change', 'shopping')
  expect(await loaded()).toEqual(['shopping'])
})

test('dauert das Laden lange, läuft nie mehr als eine Anfrage, und die letzte Änderung fehlt nicht', async () => {
  openWindow()
  latest().opens()
  await loaded()
  answer = () => new Promise((resolve) => setTimeout(resolve, 5000))
  for (let i = 0; i < 20; i++) {
    latest().says('change', 'shopping')
    await wait(200)
  }
  expect(loads).toEqual(['shopping'])
  await wait(20_000)
  expect(loads).toEqual(['shopping', 'shopping'])
})

test('bleibt eine Antwort ganz aus, hält das spätere Änderungen nicht für immer auf', async () => {
  openWindow()
  latest().opens()
  await loaded()
  answer = () => new Promise(() => {})
  latest().says('change', 'shopping')
  await wait(1000)
  answer = () => Promise.resolve()
  latest().fails()
  await wait(5000)
  latest().opens()
  await wait(10_000)
  expect(loads.filter((name) => name === 'shopping')).toHaveLength(2)
})

test('hängt schon das allererste Laden, beginnt die nächste Änderung von vorn', async () => {
  const queryClient = createQueryClient()
  const { queryKey } = shoppingQuery('h')
  const queryFn = () => {
    loads.push('shopping')
    return loads.length === 1 ? new Promise<never>(() => {}) : Promise.resolve([])
  }
  const observer = new QueryObserver(queryClient, { queryKey, queryFn })
  observer.subscribe(() => {})
  refreshSoon(queryClient, queryKey)
  await wait(1000)
  expect(loads).toHaveLength(2)
  expect(observer.getCurrentResult()).toMatchObject({ status: 'success', data: [] })
})

test('im verborgenen Fenster ist die Verbindung zu, danach wieder offen', async () => {
  const { unmount } = openWindow()
  latest().opens()
  show('hidden')
  expect(openOnes()).toHaveLength(0)
  await wait(600_000)
  expect(sources()).toHaveLength(1)
  show('visible')
  show('visible')
  expect(sources()).toHaveLength(2)
  expect(openOnes()).toHaveLength(1)
  unmount()
  expect(openOnes()).toHaveLength(0)
  show('hidden')
  show('visible')
  expect(sources()).toHaveLength(2)
})

test('ein Fenster, das verborgen geöffnet wird, wartet', () => {
  visibility = 'hidden'
  openWindow()
  expect(sources()).toHaveLength(0)
  show('visible')
  expect(sources()).toHaveLength(1)
})

test('nach einem Fehler neuer Versuch nach 5, 10, 20, 40, 60, 60 s, nach einer Verbindung wieder nach 5 s', async () => {
  openWindow()
  const waitsFor = async (seconds: number) => {
    const before = sources().length
    latest().fails()
    expect(openOnes()).toHaveLength(0)
    await wait(seconds * 1000 - 1)
    expect(sources()).toHaveLength(before)
    await wait(1)
    expect(sources()).toHaveLength(before + 1)
  }
  for (const seconds of [5, 10, 20, 40, 60, 60]) await waitsFor(seconds)
  latest().opens()
  await waitsFor(5)
})

test('wartet ein Versuch, während das Fenster verborgen wird, gibt es danach nur eine Verbindung', async () => {
  openWindow()
  latest().fails()
  show('hidden')
  await wait(60_000)
  expect(sources()).toHaveLength(1)
  show('visible')
  await wait(60_000)
  expect(openOnes()).toHaveLength(1)
  expect(sources()).toHaveLength(2)
})

test('nach «bye» erst wieder, wenn das Fenster von Neuem sichtbar wird', async () => {
  openWindow()
  latest().opens()
  latest().says('bye', 'replaced')
  expect(openOnes()).toHaveLength(0)
  await wait(600_000)
  expect(sources()).toHaveLength(1)
  show('hidden')
  show('visible')
  expect(openOnes()).toHaveLength(1)
})

test('lehnt der Server ab, prüft die App, ob der Zugang noch gilt', async () => {
  openWindow()
  latest().opens()
  await loaded()
  latest().fails()
  expect(await loaded()).toEqual([])
  await wait(5000)
  latest().fails(true)
  expect(await loaded()).toEqual(['households', 'me'])
})

test('wer ausgezogen ist, hat keine Verbindung', () => {
  const { rerender } = openWindow()
  expect(openOnes()).toHaveLength(1)
  rerender({ hid: undefined })
  expect(openOnes()).toHaveLength(0)
})
