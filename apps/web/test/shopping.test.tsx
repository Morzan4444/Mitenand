import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { client } from '../src/api/client'
import { shoppingQuery, type ShoppingItem } from '../src/api/lists'
import { createQueryClient, meQuery, signOut } from '../src/api/queries'
import { joinNames } from '../src/features/lists/names'
import { overlay, type Change } from '../src/features/lists/overlay'
import { useShopping } from '../src/features/lists/useShopping'

const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 12, minute)).toISOString()
const item = (id: string, minute: number, more: Partial<ShoppingItem> = {}): ShoppingItem => ({
  id,
  name: id,
  quantity: null,
  addedBy: 'm',
  addedByName: 'Anna',
  createdAt: at(minute),
  checkedAt: null,
  checkedByName: null,
  ...more,
})
const milk = item('Milch', 1)
const bread = item('Brot', 2)
const eggs = item('Eier', 3, { checkedAt: at(10), checkedByName: 'Ben' })

describe('Was noch nicht bestätigt ist, zeigt die Liste schon', () => {
  const now = Date.parse(at(20))
  const queued = (pending: (Change & { at: number })[]) => pending.map((change, i) => ({ ...change, opId: String(i) }))
  const shown = (...pending: (Change & { at: number })[]) =>
    overlay([milk, bread, eggs], queued(pending)).map(({ id, checkedAt }) => (checkedAt ? `(${id})` : id))

  test('hinzufügen: zuunterst bei den offenen, auch wenn die Uhr des Geräts nachgeht', () => {
    const add = { kind: 'add', id: 'Tee', name: 'Tee', quantity: null } as const
    expect(shown({ ...add, at: now })).toEqual(['Milch', 'Brot', 'Tee', '(Eier)'])
    expect(shown({ ...add, at: 0 })).toEqual(['Milch', 'Brot', 'Tee', '(Eier)'])
  })
  test('hinzufügen: nicht doppelt, wenn der Server den Eintrag schon kennt', () => {
    expect(shown({ kind: 'add', id: 'Milch', name: 'Milch', quantity: null, at: now })).toEqual(['Milch', 'Brot', '(Eier)'])
  })
  test('abhaken: zuoberst im Korb; zurücknehmen: wieder an den alten Platz', () => {
    expect(shown({ kind: 'change', id: 'Milch', changes: { checked: true }, at: 0 })).toEqual(['Brot', '(Milch)', '(Eier)'])
    expect(shown({ kind: 'change', id: 'Eier', changes: { checked: false }, at: now })).toEqual(['Milch', 'Brot', 'Eier'])
  })
  test('umbenennen, auch von etwas, das selbst noch unterwegs ist', () => {
    const result = overlay([], queued([
      { kind: 'add', id: 'x', name: 'Te', quantity: '1', at: now },
      { kind: 'change', id: 'x', changes: { name: 'Tee' }, at: now },
    ]))
    expect(result).toMatchObject([{ id: 'x', name: 'Tee', quantity: '1', checkedAt: null }])
  })
  test('entfernen; eine Änderung an Entferntem bringt es nicht zurück', () => {
    expect(shown({ kind: 'remove', ids: ['Eier', 'fremd'], at: now })).toEqual(['Milch', 'Brot'])
    expect(shown({ kind: 'change', id: 'weg', changes: { checked: true }, at: now })).toEqual(['Milch', 'Brot', '(Eier)'])
  })
})

describe('Ändern', () => {
  type Answer = (result: { data?: unknown; status?: number; code?: string }) => void
  const sent: { request: string; body: unknown; answer: Answer }[] = []
  let stored: ShoppingItem[]
  let loads = 0

  beforeEach(() => {
    sent.length = 0
    loads = 0
    stored = [milk, bread, eggs]
    const write = (method: string) => (path: string, { body }: { body: unknown }) =>
      new Promise((resolve) => {
        const answer: Answer = ({ data, status = 200, code }) =>
          resolve({ data, ...(code && { error: { error: { code } } }), response: new Response(null, { status }) })
        sent.push({ request: `${method} ${path.split('{hid}')[1]}`, body, answer })
      })
    vi.spyOn(client, 'POST').mockImplementation(write('POST') as never)
    vi.spyOn(client, 'PATCH').mockImplementation(write('PATCH') as never)
    vi.spyOn(client, 'GET').mockImplementation((async () => {
      loads++
      return { data: { items: stored }, response: new Response() }
    }) as never)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })
  let windows = 0

  async function open() {
    const queryClient = createQueryClient()
    queryClient.setQueryData(meQuery.queryKey, { id: `u${++windows}`, name: 'Anna', email: 'anna@example.com' })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useShopping('h'), { wrapper })
    await waitFor(() => expect(result.current.items).toHaveLength(3))
    const names = () => result.current.items.map(({ name, checkedAt }) => (checkedAt ? `(${name})` : name))
    return { queryClient, shopping: () => result.current, names }
  }

  test('zeigt alles sofort und sendet eines nach dem anderen, in der Reihenfolge der Eingabe', async () => {
    const { shopping, names } = await open()
    act(() => {
      shopping().add(' Tee ', '')
      shopping().add('Reis', ' 2 kg ')
      shopping().change('Milch', { checked: true })
      shopping().change('Milch', { checked: false })
    })
    await waitFor(() => expect(names()).toEqual(['Milch', 'Brot', 'Tee', 'Reis', '(Eier)']))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ request: 'POST /shopping', body: { name: 'Tee', quantity: null } })
    for (let i = 0; i < 4; i++) {
      await waitFor(() => expect(sent).toHaveLength(i + 1))
      const { id, name } = sent[i]!.body as { id: string; name: string }
      await act(async () => sent[i]!.answer(i < 2 ? { data: { item: item(id, 4 + i, { name }) } } : { data: milk }))
      expect(names()).toEqual(['Milch', 'Brot', 'Tee', 'Reis', '(Eier)'])
    }
    expect(sent[1]!.body).toMatchObject({ name: 'Reis', quantity: '2 kg' })
    expect(sent.slice(2).map(({ body }) => body)).toEqual([{ checked: true }, { checked: false }])
  })

  test('eine Antwort von vorher lässt Bestätigtes nicht verschwinden', async () => {
    const { queryClient, shopping, names } = await open()
    let old = () => {}
    vi.spyOn(client, 'GET').mockImplementationOnce((() =>
      new Promise((resolve) => (old = () => resolve({ data: { items: stored }, response: new Response() })))) as never)
    void queryClient.refetchQueries(shoppingQuery('h'))
    act(() => shopping().change('Milch', { checked: true }))
    await waitFor(() => expect(sent).toHaveLength(1))
    const checked = { ...milk, checkedAt: at(30) }
    await act(async () => sent[0]!.answer({ data: checked }))
    await act(async () => old())
    expect(names()).toEqual(['Brot', '(Milch)', '(Eier)'])
    stored = [bread, checked, eggs]
    await waitFor(() => expect(loads).toBe(2))
    expect(names()).toEqual(['Brot', '(Milch)', '(Eier)'])
  })

  test('was abgelehnt wird, steht wieder wie vorher da, mit Grund und dem letzten Namen; was darauf folgte, wird nicht gesendet', async () => {
    const { shopping, names } = await open()
    let id = ''
    act(() => void (id = shopping().add('Te', '')))
    await waitFor(() => expect(sent).toHaveLength(1))
    // Before anybody knows that it will be refused.
    act(() => shopping().change(id, { name: 'Tee', quantity: '2' }))
    act(() => shopping().change(id, { checked: true }))
    await act(async () => sent[0]!.answer({ status: 409, code: 'LIST_FULL' }))
    await waitFor(() => expect(names()).toEqual(['Milch', 'Brot', '(Eier)']))
    expect(shopping().failed!.reasons).toEqual([{ code: 'LIST_FULL', names: ['Tee'] }])
    expect(shopping().failed!.ids).toEqual([id])
    expect(sent).toHaveLength(1)

    act(() => shopping().failed!.retry!())
    expect(names()).toEqual(['Milch', 'Brot', '(Tee)', '(Eier)'])
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]!.body).toEqual({ id, name: 'Tee', quantity: '2' })
    await act(async () => sent[1]!.answer({ data: { item: item(id, 4, { name: 'Tee', quantity: '2' }) } }))
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({ request: 'PATCH /shopping/{id}', body: { checked: true } })
  })

  test('wurde es inzwischen wieder entfernt, gibt es nichts zu melden', async () => {
    const { shopping } = await open()
    let id = ''
    act(() => void (id = shopping().add('Te', '')))
    await waitFor(() => expect(sent).toHaveLength(1))
    act(() => shopping().change(id, { name: 'Tee' }))
    act(() => shopping().remove([id, 'Eier']))
    await act(async () => sent[0]!.answer({ status: 409, code: 'LIST_FULL' }))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(shopping().failed).toBeUndefined()
    expect(sent[1]).toMatchObject({ request: 'POST /shopping/remove', body: { ids: ['Eier'] } })
  })

  /** Refuses everything that is sent from here on. */
  const refuse = async (first: number, count: number, status = 409, code = 'LIST_FULL') => {
    for (let i = first; i < first + count; i++) {
      await waitFor(() => expect(sent).toHaveLength(i + 1))
      await act(async () => sent[i]!.answer({ status, code }))
    }
  }
  const failedNames = (shopping: () => ReturnType<typeof useShopping>) =>
    shopping().failed?.reasons.flatMap(({ names }) => names)

  test('was sich nicht hinzufügen liess, bleibt gemeldet, bis es ankommt; nochmals senden behält die ids', async () => {
    const { shopping, names } = await open()
    act(() => shopping().add('Tee', '2'))
    await refuse(0, 1)
    act(() => shopping().add('Reis', ''))
    await refuse(1, 1)
    await waitFor(() => expect(failedNames(shopping)).toEqual(['Tee', 'Reis']))
    expect(shopping().failed!.ids).toEqual(sent.map(({ body }) => (body as { id: string }).id))
    act(() => shopping().change('Milch', { checked: true }))
    await waitFor(() => expect(sent).toHaveLength(3))
    await act(async () => sent[2]!.answer({ data: milk }))
    expect(failedNames(shopping)).toEqual(['Tee', 'Reis'])

    act(() => shopping().failed!.retry!())
    await waitFor(() => expect(shopping().failed).toBeUndefined())
    expect(names()).toEqual(['Milch', 'Brot', 'Tee', 'Reis', '(Eier)'])
    await waitFor(() => expect(sent).toHaveLength(4))
    expect(sent[3]!.body).toEqual(sent[0]!.body)
    await act(async () => sent[3]!.answer({ data: { item: item((sent[0]!.body as { id: string }).id, 4, { name: 'Tee' }) } }))
    await refuse(4, 1)
    expect(sent[4]!.body).toEqual(sent[1]!.body)
    await waitFor(() => expect(failedNames(shopping)).toEqual(['Reis']))
    act(() => shopping().failed!.dismiss())
    await waitFor(() => expect(shopping().failed).toBeUndefined())
  })

  test('verschiedene Gründe stehen je bei ihren Namen; andere Fehler vergisst die nächste Änderung', async () => {
    const { shopping } = await open()
    act(() => shopping().add('Tee', ''))
    await refuse(0, 1)
    act(() => shopping().change('Brot', { checked: true }))
    await refuse(1, 1, 400, 'VALIDATION_ERROR')
    await waitFor(() => expect(shopping().failed!.reasons).toMatchObject([
      { code: 'LIST_FULL', names: ['Tee'] },
      { code: 'VALIDATION_ERROR', names: ['Brot'] },
    ]))
    act(() => shopping().remove(['Eier']))
    await waitFor(() => expect(failedNames(shopping)).toEqual(['Tee']))
    act(() => shopping().failed!.dismiss())
    await refuse(2, 1, 400, 'VALIDATION_ERROR')
    await waitFor(() => expect(failedNames(shopping)).toEqual(['Eier']))
    expect(shopping().failed!.retry).toBeUndefined()
  })

  test.each([
    ['Ändern', (s: ReturnType<typeof useShopping>) => s.change('Milch', { checked: true, quantity: '2 l' }),
      [{ ...milk, quantity: '2 l', checkedAt: at(30) }, bread, eggs]],
    ['Entfernen', (s: ReturnType<typeof useShopping>) => s.remove(['Milch', 'Eier']), [bread]],
  ])('hat das %s sich schon erledigt, meldet die Liste nichts', async (_, act_, after) => {
    const { shopping } = await open()
    act(() => act_(shopping()))
    await waitFor(() => expect(sent).toHaveLength(1))
    stored = after
    await act(async () => sent[0]!.answer({ status: 400, code: 'VALIDATION_ERROR' }))
    await waitFor(() => expect(shopping().failed).toBeDefined())
    await waitFor(() => expect(shopping().failed).toBeUndefined())
  })

  test('was doch auf der Liste steht, wird auch dann nicht mehr gemeldet, wenn es später jemand entfernt', async () => {
    const { queryClient, shopping, names } = await open()
    act(() => shopping().add('Tee', ''))
    await waitFor(() => expect(sent).toHaveLength(1))
    stored = [...stored, item((sent[0]!.body as { id: string }).id, 4, { name: 'Tee' })]
    await act(async () => sent[0]!.answer({ status: 400, code: 'VALIDATION_ERROR' }))
    await waitFor(() => expect(shopping().failed).toBeDefined())
    await waitFor(() => expect(shopping().failed).toBeUndefined())
    stored = [milk]
    await act(() => queryClient.refetchQueries(shoppingQuery('h')))
    await waitFor(() => expect(names()).toEqual(['Milch']))
    expect(shopping().failed).toBeUndefined()
  })

  test('meldet nichts mehr, sobald der Eintrag da ist', async () => {
    const { shopping, names } = await open()
    act(() => shopping().add('Tee', ''))
    await waitFor(() => expect(sent).toHaveLength(1))
    stored = [...stored, item((sent[0]!.body as { id: string }).id, 4, { name: 'Tee' })]
    await act(async () => sent[0]!.answer({ status: 400, code: 'VALIDATION_ERROR' }))
    await waitFor(() => expect(shopping().failed).toBeDefined())
    await waitFor(() => expect(names()).toEqual(['Milch', 'Brot', 'Tee', '(Eier)']))
    expect(shopping().failed).toBeUndefined()
  })

  test('mehr als 300 auf einmal entfernt es in Teilen', async () => {
    const { shopping } = await open()
    act(() => shopping().remove(Array.from({ length: 301 }, (_, i) => String(i))))
    await waitFor(() => expect(sent).toHaveLength(1))
    await act(async () => sent[0]!.answer({ status: 204 }))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent.map(({ body }) => (body as { ids: string[] }).ids.length)).toEqual([300, 1])
  })

  test('nichts zu entfernen sendet nichts', async () => {
    const { shopping } = await open()
    act(() => shopping().remove([]))
    await act(async () => {})
    expect(sent).toHaveLength(0)
  })

  test('nach dem Abmelden wird nichts mehr gesendet, was noch wartete', async () => {
    const { queryClient, shopping } = await open()
    act(() => {
      shopping().add('Tee', '')
      shopping().add('Reis', '')
    })
    await waitFor(() => expect(sent).toHaveLength(1))
    await act(() => signOut(queryClient))
    await act(async () => sent[0]!.answer({ status: 401, code: 'UNAUTHENTICATED' }))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(sent).toHaveLength(1)
  })
})

test('Namen mit Komma, nach höchstens 200 Zeichen gekürzt', () => {
  expect(joinNames(['Milch', 'Brot'])).toBe('Milch, Brot')
  expect(joinNames(['a'.repeat(99), 'b'.repeat(99)])).toHaveLength(200)
  const long = joinNames(['a'.repeat(99), 'b'.repeat(97), 'c'.repeat(100)])
  expect(long).toBe(`${'a'.repeat(99)}, ${'b'.repeat(97)} …`)
  expect(long).toHaveLength(200)
  expect(joinNames(['a'.repeat(99), 'b'.repeat(98), 'c'])).toBe(`${'a'.repeat(99)} …`)
})
