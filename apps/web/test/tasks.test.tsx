import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { client } from '../src/api/client'
import { doneTasksQuery, taskQuery, tasksQuery, type Task } from '../src/api/lists'
import { createQueryClient, membersQuery, refreshSoon, type Member } from '../src/api/queries'
import { dueLabel, tasksForHome } from '../src/features/lists/tasks'
import { TaskRow } from '../src/features/lists/TaskRow'
import { storeTask } from '../src/features/lists/taskWrites'
import { useDoneTasks } from '../src/features/lists/useDoneTasks'
import { useTaskForm } from '../src/features/lists/useTaskForm'
import { useToday } from '../src/features/lists/useToday'

const task = (id: string, more: Partial<Task> = {}): Task => ({
  id,
  version: 1,
  title: id,
  note: '',
  hasNote: false,
  assigneeId: null,
  dueOn: null,
  createdBy: 'anna',
  createdAt: '2027-01-01T12:00:00.000Z',
  doneAt: null,
  doneByName: null,
  ...more,
})
const member = (id: string, status: Member['status'] = 'active') => ({ id, name: id, status }) as Member

describe('Frist', () => {
  test.each([
    ['2027-01-03', '2027-01-04', 'überfällig seit 3. Januar 2027', true],
    ['2027-01-04', '2027-01-04', 'heute', false],
    ['2027-01-05', '2027-01-04', 'morgen', false],
    ['2027-01-06', '2027-01-04', '6. Januar 2027', false],
    ['2027-01-01', '2026-12-31', 'morgen', false],
    ['2026-12-31', '2027-01-01', 'überfällig seit 31. Dezember 2026', true],
    ['2028-02-29', '2028-02-28', 'morgen', false],
  ])('%s, wenn heute %s ist: %s', (dueOn, today, text, overdue) => {
    expect(dueLabel(dueOn, today)).toEqual({ text, overdue })
  })
})

describe('Aufgaben auf der Startseite', () => {
  const today = '2026-12-28'
  const members = [member('anna'), member('ben'), member('caro', 'movedOut'), member('dario', 'closed')]
  const shown = (...tasks: Task[]) => tasksForHome(tasks, 'anna', members, today).map(({ id }) => id)

  test('eigene, solche ohne Person und solche von Ausgezogenen, aber keine fremden', () => {
    const due = (id: string, assigneeId: string | null) => task(id, { assigneeId, dueOn: today })
    const all = [due('eigene', 'anna'), due('Bens', 'ben'), due('offen', null), due('Caros', 'caro'), due('Darios', 'dario')]
    expect(shown(...all)).toEqual(['eigene', 'offen', 'Caros', 'Darios'])
  })
  test('wer noch nicht in der geladenen Liste steht, ist nicht ausgezogen', () => {
    expect(shown(task('Elifs', { assigneeId: 'elif', dueOn: today }))).toEqual([])
  })
  test('überfällige und bis in 7 Tagen fällige, ohne Frist nicht', () => {
    const due = (dueOn: string | null) => task(String(dueOn), { dueOn })
    expect(shown(due('2026-01-01'), due('2027-01-04'), due('2027-01-05'), due(null))).toEqual(['2026-01-01', '2027-01-04'])
  })
  test('höchstens fünf, die dringendsten', () => {
    expect(shown(...['1', '2', '3', '4', '5', '6'].map((id) => task(id, { dueOn: today })))).toEqual(['1', '2', '3', '4', '5'])
  })
})

test('nach Mitternacht ist ein neuer Tag, ohne dass jemand etwas tut', () => {
  vi.useFakeTimers({ now: new Date('2026-12-31T22:59:30Z') })
  try {
    const { result } = renderHook(() => useToday('Europe/Zurich'))
    expect(result.current).toBe('2026-12-31')
    act(() => void vi.advanceTimersByTime(60_000))
    expect(result.current).toBe('2027-01-01')
  } finally {
    vi.useRealTimers()
  }
})

function provide() {
  const queryClient = createQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return { queryClient, wrapper }
}

test('eine gespeicherte Aufgabe steht sofort am richtigen Ort', async () => {
  const { queryClient } = provide()
  const open = tasksQuery('h').queryKey
  const done = doneTasksQuery('h').queryKey
  const [a, b, c] = [task('a', { dueOn: '2027-01-02' }), task('b'), task('c', { doneAt: '2027-01-01T13:00:00.000Z' })]
  queryClient.setQueryData(open, [a, b])
  queryClient.setQueryData(done, { pages: [{ tasks: [c], nextCursor: null }], pageParams: [undefined] })
  const ids = () => [
    queryClient.getQueryData(open)!.map(({ id }) => id),
    queryClient.getQueryData(done)!.pages.flatMap(({ tasks }) => tasks.map(({ id }) => id)),
  ]
  await storeTask(queryClient, 'h', 'd', task('d', { dueOn: '2027-01-01' }))
  expect(ids()).toEqual([['d', 'a', 'b'], ['c']])
  await storeTask(queryClient, 'h', 'a', { ...a, doneAt: '2027-01-02T12:00:00.000Z' })
  expect(ids()).toEqual([['d', 'b'], ['a', 'c']])
  await storeTask(queryClient, 'h', 'c', { ...c, doneAt: null })
  await storeTask(queryClient, 'h', 'd', null)
  expect(ids()).toEqual([['b', 'c'], ['a']])
})

test('die Listen behalten keine Notizen, das Formular schon', async () => {
  const { queryClient } = provide()
  queryClient.setQueryData(tasksQuery('h').queryKey, [])
  const stored = task('a', { note: 'Küche', hasNote: true })
  await storeTask(queryClient, 'h', 'a', stored)
  const [listed] = queryClient.getQueryData(tasksQuery('h').queryKey)!
  expect(listed).toMatchObject({ id: 'a', hasNote: true })
  expect(listed).not.toHaveProperty('note')
  expect(queryClient.getQueryData(taskQuery('h', 'a').queryKey)).toEqual(stored)
})

describe('Notiz', () => {
  let load: () => Promise<unknown>
  const answer = (note: string) => async () => ({ data: task('a', { note, hasNote: true }), response: new Response() })
  const refuse = (status: number, code: string) => async () => ({ error: { error: { code } }, response: new Response(null, { status }) })
  const get = vi.fn(() => load())
  beforeEach(() => {
    get.mockClear()
    vi.spyOn(client, 'GET').mockImplementation(get as never)
  })
  afterEach(() => vi.restoreAllMocks())

  async function unfold() {
    const { queryClient, wrapper } = provide()
    queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } })
    render(<TaskRow hid="h" task={task('a', { hasNote: true })} facts={null} onCheck={() => {}} />, { wrapper })
    expect(get).not.toHaveBeenCalled()
    await userEvent.click(screen.getByText('Notiz'))
    return queryClient
  }

  test('lädt erst beim Aufklappen und bleibt danach aktuell', async () => {
    load = answer('Küche')
    const queryClient = await unfold()
    await screen.findByText('Küche')
    load = answer('Bad')
    // As a message about a change does it.
    refreshSoon(queryClient, tasksQuery('h').queryKey)
    await screen.findByText('Bad')
  })

  test('sagt, dass sie lädt, und was nicht ging, und lädt auf Wunsch nochmals', async () => {
    let fail = (_: Error) => {}
    load = () => new Promise((_, reject) => (fail = reject))
    await unfold()
    await screen.findByText('Einen Moment …')
    fail(new TypeError('Failed to fetch'))
    expect((await screen.findByRole('alert')).textContent).toContain('Keine Verbindung')
    load = answer('Küche')
    await userEvent.click(screen.getByRole('button', { name: 'Nochmals versuchen' }))
    await screen.findByText('Küche')
  })

  test('zeigt nichts, wenn die Aufgabe gerade gelöscht wurde', async () => {
    load = refuse(404, 'NOT_FOUND')
    await unfold()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('Erledigtes seitenweise', () => {
  const pages = [{ tasks: [task('a')], nextCursor: '1' }, { tasks: [task('b')], nextCursor: null }]
  let requests: { cursor: string | undefined; answer: (status?: number) => void }[]
  beforeEach(() => {
    requests = []
    vi.spyOn(client, 'GET').mockImplementation(((_path: string, { params }: { params: { query: { cursor?: string } } }) =>
      new Promise((resolve) => {
        const { cursor } = params.query
        const data = pages[Number(cursor ?? 0)]
        requests.push({ cursor, answer: (status = 200) => resolve({ data, response: new Response(null, { status }) }) })
      })) as never)
  })
  afterEach(() => vi.restoreAllMocks())

  async function open() {
    const { queryClient, wrapper } = provide()
    const { result } = renderHook(() => useDoneTasks('h'), { wrapper })
    await answer(0)
    await waitFor(() => expect(result.current.hasNextPage).toBe(true))
    const refresh = () => act(async () => void queryClient.invalidateQueries({ queryKey: tasksQuery('h').queryKey }))
    const more = () => act(async () => void result.current.fetchNextPage())
    const ids = () => result.current.data?.map(({ id }) => id)
    return { result, refresh, more, ids }
  }
  async function answer(index: number, status?: number) {
    await waitFor(() => expect(requests.length).toBeGreaterThan(index))
    await act(async () => requests[index]!.answer(status))
  }

  test('ändert jemand etwas, während die nächste Seite lädt, kommt sie trotzdem', async () => {
    const { refresh, more, ids } = await open()
    await more()
    expect(requests[1]!.cursor).toBe('1')
    await refresh()
    await answer(1)
    await answer(2)
    await answer(3)
    await waitFor(() => expect(ids()).toEqual(['a', 'b']))
  })

  test('verlangt jemand mehr, während neu geladen wird, geht das Neuladen nicht verloren', async () => {
    const { refresh, more, ids } = await open()
    await refresh()
    await more()
    expect(requests.map(({ cursor }) => cursor)).toEqual([undefined, undefined])
    await answer(1)
    await answer(2)
    await waitFor(() => expect(ids()).toEqual(['a', 'b']))
  })

  test('scheitert die nächste Seite, versucht es erst ein weiterer Druck nochmals', async () => {
    const { result, more, ids } = await open()
    await more()
    await answer(1, 403)
    await waitFor(() => expect(result.current.isFetchNextPageError).toBe(true))
    expect(requests).toHaveLength(2)
    await more()
    await answer(2)
    await waitFor(() => expect(ids()).toEqual(['a', 'b']))
  })
})

describe('Formular', () => {
  type Answer = { data?: unknown; status?: number; code?: string } | 'lost'
  let answers: Answer[]
  let sent: { method: string; body: Record<string, unknown> }[]
  let stored: Task | undefined

  beforeEach(() => {
    answers = []
    sent = []
    stored = undefined
    const write = (method: string) => async (_path: string, { body }: { body: Record<string, unknown> }) => {
      sent.push({ method, body })
      const answer = answers.shift()
      if (!answer) throw new Error('unexpected request')
      if (answer === 'lost') throw new TypeError('fetch failed')
      const { data, status = 200, code } = answer
      return { data, ...(code && { error: { error: { code } } }), response: new Response(null, { status }) }
    }
    vi.spyOn(client, 'POST').mockImplementation(write('POST') as never)
    vi.spyOn(client, 'PUT').mockImplementation(write('PUT') as never)
    vi.spyOn(client, 'GET').mockImplementation((async () =>
      stored
        ? { data: stored, response: new Response() }
        : { error: { error: { code: 'NOT_FOUND' } }, response: new Response(null, { status: 404 }) }) as never)
  })
  afterEach(() => vi.restoreAllMocks())

  function open(initial?: Task, isOpen = true) {
    const onSaved = vi.fn()
    const { wrapper, queryClient } = provide()
    const { result, rerender, unmount } = renderHook(({ task }) => useTaskForm({ hid: 'h', task, isOpen, onSaved }), {
      wrapper,
      initialProps: { task: initial },
    })
    const type = (changes: object) => act(() => result.current.setDraft((draft) => ({ ...draft, ...changes })))
    const save = async () => {
      act(() => result.current.submit())
      await waitFor(() => expect(result.current.save.isPending).toBe(false))
    }
    return { queryClient, unmount, form: () => result.current, reload: (task: Task) => rerender({ task }), type, save, onSaved }
  }
  const windows = task('t', { title: 'Fenster', note: 'Küche', version: 3 })
  const changed = { status: 409, code: 'TASK_CHANGED' }

  test('ersetzt Tabulatoren durch Leerzeichen und behält Zeilen', async () => {
    const { type, save, onSaved } = open()
    type({ title: 'Fenster\tputzen ', note: 'Küche\tzuerst\nBad\n' })
    answers = [{ data: task('neu'), status: 201 }]
    await save()
    expect(sent[0]).toMatchObject({
      method: 'POST',
      body: { title: 'Fenster putzen', note: 'Küche zuerst\nBad', assigneeId: null, dueOn: null },
    })
    expect(onSaved).toHaveBeenCalledOnce()
  })

  test('eine Wiederholung hat dieselbe ID; wurde die Aufgabe seither gelöscht, ist das kein Fehlschlag', async () => {
    const { form, type, save, onSaved } = open()
    type({ title: 'Fenster' })
    answers = ['lost', { status: 404, code: 'NOT_FOUND' }]
    await save()
    expect(form().save.error).toMatchObject({ code: 'NETWORK_ERROR' })
    expect(form().gone).toBeUndefined()
    await save()
    expect(sent[1]).toEqual(sent[0])
    expect(form().gone).toBe('afterCreating')
    expect(onSaved).not.toHaveBeenCalled()
  })

  test('kam der erste Versuch doch an, wird die Korrektur daran gespeichert', async () => {
    const { type, save, onSaved } = open()
    type({ title: 'Fenster' })
    answers = ['lost']
    await save()
    const id = sent[0]!.body.id as string
    stored = task(id, { title: 'Fenster' })
    type({ title: 'Fenster putzen' })
    answers = [{ status: 409, code: 'ID_IN_USE' }, { data: task(id, { version: 2 }) }]
    await save()
    expect(sent[2]).toMatchObject({ method: 'PUT', body: { version: 1, title: 'Fenster putzen' } })
    expect(onSaved).toHaveBeenCalledOnce()
  })

  test('hat jemand anderes geändert, bleibt das Getippte, und das nächste Speichern gründet auf der neuen Fassung', async () => {
    const { form, type, save, onSaved } = open(windows)
    type({ title: 'Fenster putzen' })
    const theirs = { ...windows, version: 4, title: 'Fenster im Bad', note: 'Küche und Bad', assigneeId: 'ben' }
    // Marked as done as well, so it is no longer among the open ones.
    stored = { ...theirs, doneAt: '2027-01-02T12:00:00.000Z' }
    answers = [changed]
    await save()
    expect(form().save.error).toMatchObject({ code: 'TASK_CHANGED' })
    expect(form().conflict).toMatchObject({ title: 'Fenster im Bad' })
    // What was not touched here takes over what the others wrote.
    expect(form().draft).toEqual({ title: 'Fenster putzen', note: 'Küche und Bad', assigneeId: 'ben', dueOn: '' })
    expect(onSaved).not.toHaveBeenCalled()
    answers = [{ data: { ...theirs, version: 5 } }]
    await save()
    expect(sent.at(-1)!.body).toMatchObject({ version: 4, title: 'Fenster putzen', note: 'Küche und Bad' })
    expect(onSaved).toHaveBeenCalledOnce()
  })

  test('die eigene Änderung, deren Antwort verloren ging, gilt nicht als fremde', async () => {
    const { type, save, onSaved } = open(windows)
    type({ title: 'Fenster putzen' })
    answers = ['lost']
    await save()
    stored = { ...windows, version: 4, title: 'Fenster putzen' }
    type({ title: 'Alle Fenster' })
    answers = [changed, { data: { ...windows, version: 5 } }]
    await save()
    expect(sent.at(-1)!.body).toMatchObject({ version: 4, title: 'Alle Fenster' })
    expect(onSaved).toHaveBeenCalledOnce()
  })

  test('was zurückgenommen wurde, nachdem es vielleicht schon ankam, gilt als getippt', async () => {
    const { form, type, save } = open(windows)
    type({ title: 'Türen' })
    answers = ['lost']
    await save()
    type({ title: 'Fenster' })
    stored = { ...windows, version: 5, title: 'Türen', note: 'Bad' }
    answers = [changed]
    await save()
    expect(form().draft).toMatchObject({ title: 'Fenster', note: 'Bad' })
  })

  test('wurde die Aufgabe gelöscht, bleibt das Getippte stehen', async () => {
    const { form, type, save } = open(windows)
    type({ title: 'Türen' })
    answers = [{ status: 404, code: 'NOT_FOUND' }]
    await save()
    expect(form().gone).toBe('whileEditing')
    expect(form().draft.title).toBe('Türen')
  })

  test('gingen die Antworten auf Erfassen und Korrektur verloren, gilt die eigene Korrektur nicht als fremde Fassung', async () => {
    const { form, type, save, onSaved } = open()
    type({ title: 'Fenster' })
    answers = ['lost']
    await save()
    const id = sent[0]!.body.id as string
    stored = task(id, { title: 'Fenster' })
    type({ title: 'Fenster putzen' })
    answers = [{ status: 409, code: 'ID_IN_USE' }, 'lost']
    await save()
    stored = task(id, { title: 'Fenster putzen', version: 2 })
    type({ title: 'Alle Fenster putzen' })
    answers = [changed, { data: task(id, { version: 3 }) }]
    await save()
    expect(form().conflict).toBeUndefined()
    expect(sent.at(-1)).toMatchObject({ method: 'PUT', body: { version: 2, title: 'Alle Fenster putzen' } })
    expect(onSaved).toHaveBeenCalledOnce()
  })

  test('ist das Formular schon verlassen, wird die Antwort gespeichert, aber niemand weitergeleitet', async () => {
    const { queryClient, unmount, type, form, onSaved } = open(windows)
    queryClient.setQueryData(tasksQuery('h').queryKey, [windows])
    type({ title: 'Türen' })
    answers = [{ data: { ...windows, title: 'Türen', version: 4 } }]
    act(() => form().submit())
    unmount()
    await waitFor(() => expect(queryClient.getQueryData(tasksQuery('h').queryKey)).toMatchObject([{ title: 'Türen' }]))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(onSaved).not.toHaveBeenCalled()
  })

  test('wohnt die gewählte Person nicht mehr hier, werden die Mitglieder neu geladen', async () => {
    const { queryClient, type, save } = open(windows)
    const { queryKey } = membersQuery('h')
    queryClient.setQueryData(queryKey, [member('ben')])
    type({ assigneeId: 'ben' })
    answers = [{ status: 400, code: 'ASSIGNEE_NOT_ACTIVE' }]
    await save()
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true)
  })

  test('ist die Aufgabe nicht mehr offen, fragt auch ein Speichern ohne Änderung den Server', async () => {
    const { save, onSaved } = open(windows, false)
    const done = { ...windows, doneAt: '2027-01-02T12:00:00.000Z' }
    answers = [{ data: done }]
    await save()
    expect(sent).toHaveLength(1)
    expect(onSaved).toHaveBeenCalledWith(done)
  })

  test('ohne Änderung wird nichts gesendet', async () => {
    const { save, onSaved } = open(windows)
    await save()
    expect(sent).toEqual([])
    expect(onSaved).toHaveBeenCalledOnce()
  })

  test('zeigt, was andere ändern, solange hier niemand getippt hat', () => {
    const untouched = open(windows)
    untouched.reload({ ...windows, version: 4, note: 'Bad' })
    expect(untouched.form().draft.note).toBe('Bad')
    const touched = open(windows)
    touched.type({ title: 'Türen' })
    touched.reload({ ...windows, version: 4, note: 'Bad' })
    expect(touched.form().draft).toMatchObject({ title: 'Türen', note: 'Küche' })
  })
})
