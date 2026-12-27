import { QueryObserver } from '@tanstack/react-query'
import { client } from '../src/api/client'
import { shoppingQuery, type ListItem } from '../src/api/lists'
import { createQueryClient, meQuery, refreshSoon, signIn } from '../src/api/queries'
import { lastKnown } from '../src/features/lists/lastKnown'
import { outbox } from '../src/features/lists/outbox'
import { takeOffChecked } from '../src/features/lists/takeOff'

const item = (id: string, isChecked = true): ListItem => {
  const createdAt = '2027-01-01T12:00:00.000Z'
  return { id, name: id, quantity: null, createdAt, checkedAt: isChecked ? createdAt : null }
}
const { queryKey } = shoppingQuery('h')
type Answer = { data?: unknown; error?: unknown; response: Response }
const list = (...items: ListItem[]): Answer => ({ data: { items }, response: new Response() })
const refusal = (status: number, code: string): Answer => ({
  error: { error: { code, message: 'x' } },
  response: new Response(null, { status }),
})

let users = 0
/** Milk and bread were bought, and both are checked as far as this device knows. */
function setUp(load: () => Promise<Answer>) {
  vi.spyOn(client, 'GET').mockImplementation(load as never)
  // What is to be removed stays in the queue.
  vi.spyOn(client, 'POST').mockImplementation((() => new Promise(() => {})) as never)
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } })
  lastKnown(queryClient)
  queryClient.setQueryData(meQuery.queryKey, { id: `u${++users}`, name: 'Anna', email: 'anna@example.com' })
  queryClient.setQueryData(queryKey, [item('Milch'), item('Brot')])
  const removed = () =>
    outbox(queryClient).pending('h').flatMap((operation) => (operation.kind === 'remove' ? operation.ids : []))
  return { queryClient, removed }
}
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

test('nach dem Einkauf zählt, was der Server jetzt sagt, nicht was hier noch steht', async () => {
  const { queryClient, removed } = setUp(async () => list(item('Milch'), item('Brot', false), item('Tee')))
  await takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  expect(removed()).toEqual(['Milch'])
})

test('auch wenn beim Laden die Nachricht über eine Änderung eintrifft', async () => {
  let answer = (_: Answer) => {}
  const { queryClient, removed } = setUp(() => new Promise((done) => (answer = done)))
  const cancel = vi.spyOn(queryClient, 'cancelQueries')
  const done = takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  cancel.mockClear()
  refreshSoon(queryClient, queryKey)
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
  answer(list(item('Milch'), item('Brot', false)))
  await done
  expect(removed()).toEqual(['Milch'])
})

test('auch wenn beim Laden eine eigene Änderung den Server erreicht', async () => {
  const answers: ((answer: Answer) => void)[] = []
  const { queryClient, removed } = setUp(() => new Promise((done) => answers.push(done)))
  const done = takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  // As the outbox does it.
  await queryClient.cancelQueries({ queryKey })
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[1]!(list(item('Milch'), item('Brot', false)))
  await done
  expect(removed()).toEqual(['Milch'])
})

test('auch wenn die Uhr des Geräts seither zurückgestellt wurde und die Liste offen ist', async () => {
  const load = vi.fn(async () => list(item('Milch'), item('Brot', false)))
  const { queryClient, removed } = setUp(load)
  onTestFinished(new QueryObserver(queryClient, { ...shoppingQuery('h'), staleTime: Infinity }).subscribe(() => {}))
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now - 3_600_000)
  await takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  expect(load).toHaveBeenCalledOnce()
  expect(removed()).toEqual(['Milch'])
})

test('wird jedes Laden abgebrochen, hört es irgendwann auf und nimmt nichts weg', async () => {
  const load = vi.fn(() => new Promise<Answer>(() => {}))
  const { queryClient, removed } = setUp(load)
  load.mockImplementation(() => {
    setTimeout(() => void queryClient.cancelQueries({ queryKey }))
    return new Promise(() => {})
  })
  await takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  expect(load).toHaveBeenCalledTimes(20)
  expect(removed()).toEqual([])
})

test('meldet sich inzwischen jemand anderes an, geschieht nichts mehr', async () => {
  const load = vi.fn(() => new Promise<Answer>(() => {}))
  const { queryClient, removed } = setUp(load)
  const done = takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
  await signIn(queryClient, { id: `u${++users}`, name: 'Ben', email: 'ben@example.com' })
  await done
  expect(load).toHaveBeenCalledTimes(1)
  expect(removed()).toEqual([])
})

test('ohne Verbindung zählt, was das Gerät zuletzt wusste', async () => {
  const { queryClient, removed } = setUp(() => Promise.reject(new TypeError('Failed to fetch')))
  await takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  expect(removed()).toEqual(['Milch', 'Brot'])
})

test('lehnt der Server das Laden ab, bleibt alles auf der Liste', async () => {
  const { queryClient, removed } = setUp(async () => refusal(400, 'INVALID_REQUEST'))
  await takeOffChecked(queryClient, 'h', ['Milch', 'Brot'])
  expect(removed()).toEqual([])
})
