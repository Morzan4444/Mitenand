import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { households, memberships, sessions, taskRequests, tasks } from '../src/db/schema.js'
import { withHousehold } from '../src/households/access.js'
import { MINUTE } from '../src/units.js'
import { createHousehold, createTestApp, whileLocked } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(() => t.setNow(START))

type Name = 'Anna' | 'Ben'
interface ListedTask {
  id: string
  version: number
  title: string
  hasNote: boolean
  assigneeId: string | null
  dueOn: string | null
  doneAt: string | null
  doneByName: string | null
}
type Task = ListedTask & { note: string }
/** As the lists show it. */
const listed = ({ note: _, ...task }: Task): ListedTask => task
const after = (ms: number) => t.setNow(new Date(START.getTime() + ms))
const code = (res: { statusCode: number; body: string }) => [res.statusCode, res.body && JSON.parse(res.body).error?.code]

function setLimit(limit: number) {
  const before = t.config.LIMIT_TASKS_PER_HOUSEHOLD
  t.config.LIMIT_TASKS_PER_HOUSEHOLD = limit
  onTestFinished(() => void (t.config.LIMIT_TASKS_PER_HOUSEHOLD = before))
}

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
  await t.db.update(sessions).set({ expiresAt: new Date('2030-01-01') })
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object, as: Name = 'Anna') =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}/tasks${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  return {
    householdId,
    members,
    call,
    async add(title: string, more: object = {}, as: Name = 'Anna'): Promise<Task> {
      const res = await call('POST', '', { id: randomUUID(), title, ...more }, as)
      expect([res.statusCode, res.json().title]).toEqual([201, title])
      return res.json()
    },
    put: ({ id, version, title, note, assigneeId, dueOn }: Task, changes: object, as: Name = 'Anna') =>
      call('PUT', `/${id}`, { version, title, note, assigneeId, dueOn, ...changes }, as),
    async setDone(id: string, done: boolean, as: Name = 'Anna'): Promise<Task> {
      const res = await call('PUT', `/${id}/done`, { done }, as)
      expect(res.statusCode).toBe(200)
      return res.json()
    },
    one: async (id: string): Promise<Task> => (await call('GET', `/${id}`)).json(),
    open: async (): Promise<ListedTask[]> => (await call('GET', '')).json().tasks,
    done: async (cursor = ''): Promise<{ tasks: ListedTask[]; nextCursor: string | null }> =>
      (await call('GET', `/done${cursor && `?cursor=${encodeURIComponent(cursor)}`}`)).json(),
    moveOut: (name: Name) =>
      t.db
        .update(memberships)
        .set({ joinedOn: '2027-01-01', leftOn: '2027-01-05' })
        .where(eq(memberships.id, members[name].membershipId)),
  }
}

describe('Aufgaben', () => {
  test('erfassen, zuteilen, erledigen und wieder öffnen', async () => {
    const wg = await setUp()
    const ben = wg.members.Ben.membershipId
    const task = await wg.add('Velo flicken')
    const expected = {
      id: task.id,
      version: 1,
      title: 'Velo flicken',
      hasNote: false,
      note: '',
      assigneeId: null,
      dueOn: null,
      createdBy: wg.members.Anna.membershipId,
      createdAt: START.toISOString(),
      doneAt: null,
      doneByName: null,
    }
    expect(task).toEqual(expected)

    // The day may be in the past.
    const res = await wg.put(task, { assigneeId: ben.toUpperCase(), dueOn: '2027-01-02' })
    const assigned = { ...expected, version: 2, assigneeId: ben, dueOn: '2027-01-02' }
    expect([res.statusCode, res.json()]).toEqual([200, assigned])
    expect(await wg.open()).toEqual([listed(assigned)])

    after(MINUTE)
    const done = { ...assigned, doneAt: t.now().toISOString(), doneByName: 'Ben' }
    expect(await wg.setDone(task.id, true, 'Ben')).toEqual(done)
    expect([await wg.open(), await wg.done()]).toEqual([[], { tasks: [listed(done)], nextCursor: null }])

    for (let i = 0; i < 2; i++) expect(await wg.setDone(task.id, false)).toEqual(assigned)
    expect([await wg.open(), await wg.done()]).toEqual([[listed(assigned)], { tasks: [], nextCursor: null }])
  })

  test('Reihenfolge: Frist vor ohne Frist', async () => {
    const wg = await setUp()
    const due = { A: undefined, B: '2027-02-01', C: '2027-01-20', D: undefined, E: '2027-02-01' }
    for (const [i, [title, dueOn]] of Object.entries(due).entries()) {
      after(i * MINUTE)
      await wg.add(title, { dueOn })
    }
    expect((await wg.open()).map((task) => task.title)).toEqual(['C', 'B', 'E', 'A', 'D'])
  })

  test('Notiz mit Zeilenumbruch bleibt erhalten', async () => {
    const wg = await setUp()
    const task = await wg.add('Einkauf', { note: ' Zeile 1\r\nZeile 2\n\nZeile 4\n' })
    expect(task.note).toBe('Zeile 1\nZeile 2\n\nZeile 4')
    expect((await wg.put(task, { note: 'a\nb' })).json().note).toBe('a\nb')
    // The lists only say that there is one.
    const [inList] = await wg.open()
    expect([inList, await wg.one(task.id)]).toEqual([listed({ ...task, version: 2 }), { ...task, version: 2, note: 'a\nb' }])
    expect(inList!.hasNote).toBe(true)
    expect(inList).not.toHaveProperty('note')
    const done = await wg.setDone(task.id, true)
    expect([(await wg.done()).tasks, await wg.one(task.id)]).toEqual([[listed(done)], done])
    await wg.call('DELETE', `/${task.id}`)
    // Counted as it is stored.
    expect((await wg.add('Lang', { note: 'x\r\n'.repeat(999) + 'xy' })).note).toHaveLength(2000)
  })

  test.each([
    [{ title: ' ' }, 'VALIDATION_ERROR'],
    [{ title: 'x'.repeat(201) }, 'VALIDATION_ERROR'],
    [{ title: 'a\nb' }, 'VALIDATION_ERROR'],
    [{ title: '\u200b' }, 'UNREADABLE_TEXT'],
    [{ note: 'a\u0007b' }, 'VALIDATION_ERROR'],
    [{ note: 'a\rb' }, 'VALIDATION_ERROR'],
    [{ note: 'a\ud800b' }, 'VALIDATION_ERROR'],
    [{ note: 'x'.repeat(2001) }, 'VALIDATION_ERROR'],
    [{ note: 'a\u2028b' }, 'UNREADABLE_TEXT'],
    [{ note: 'a\n\u202eb' }, 'UNREADABLE_TEXT'],
    [{ dueOn: '2027-02-30' }, 'VALIDATION_ERROR'],
    [{ dueOn: '0000-01-01' }, 'VALIDATION_ERROR'],
  ])('ungültige Eingabe (%#)', async (input, expected) => {
    const wg = await setUp()
    const task = await wg.add('Putzen')
    expect(code(await wg.call('POST', '', { id: randomUUID(), title: 'x', ...input }))).toEqual([400, expected])
    expect(code(await wg.put(task, input))).toEqual([400, expected])
  })

  test('löschen, und Unbekanntes gibt es nicht', async () => {
    const wg = await setUp()
    const task = await wg.add('Putzen')
    expect((await wg.call('DELETE', `/${task.id}`, undefined, 'Ben')).statusCode).toBe(204)
    expect(await wg.open()).toEqual([])
    for (const id of [task.id, randomUUID(), 'keine-uuid']) {
      const requests = [
        wg.call('GET', `/${id}`),
        wg.call('DELETE', `/${id}`),
        wg.call('PUT', `/${id}/done`, { done: true }),
        wg.put({ ...task, id }, { title: 'x' }),
      ]
      for (const res of await Promise.all(requests)) expect(code(res)).toEqual([404, 'NOT_FOUND'])
    }
  })
})

describe('Wiederholte und gleichzeitige Anfragen', () => {
  test('dieselbe Anfrage zweimal ergibt eine Aufgabe', async () => {
    const wg = await setUp()
    const payload = { id: randomUUID(), title: 'Putzen' }
    const add = (more: object = {}) => wg.call('POST', '', { ...payload, ...more })
    const results = await whileLocked(t.db, wg.householdId, [add, add])
    expect(results.map((res) => res.statusCode)).toEqual([201, 200])
    expect(results[1]!.json()).toEqual(results[0]!.json())
    // The same content, only written out.
    expect((await add({ note: '', assigneeId: null, dueOn: null })).statusCode).toBe(200)
    for (const other of [{ title: 'Kochen' }, { note: 'x' }, { dueOn: '2027-02-01' }]) {
      expect(code(await add(other))).toEqual([409, 'ID_IN_USE'])
    }
    expect(await wg.open()).toHaveLength(1)
  })

  test('auch nach einer Änderung zählt, was zuerst geschickt wurde', async () => {
    const wg = await setUp()
    const payload = { id: randomUUID(), title: 'Putzen', assigneeId: wg.members.Ben.membershipId }
    const task = (await wg.call('POST', '', payload)).json()
    await wg.put(task, { title: 'Bad putzen' })
    const done = await wg.setDone(task.id, true)
    await wg.moveOut('Ben')
    const repeated = await wg.call('POST', '', payload)
    expect([repeated.statusCode, repeated.json()]).toEqual([200, done])
    expect(done.title).toBe('Bad putzen')
    expect(code(await wg.call('POST', '', { ...payload, title: 'Bad putzen' }))).toEqual([409, 'ID_IN_USE'])
  })

  test('eine gelöschte Aufgabe kommt durch eine wiederholte Anfrage nicht zurück', async () => {
    const wg = await setUp()
    const payload = { id: randomUUID(), title: 'Putzen' }
    await wg.call('POST', '', payload)
    await wg.call('DELETE', `/${payload.id}`)
    expect(code(await wg.call('POST', '', payload))).toEqual([404, 'NOT_FOUND'])
    expect(await wg.open()).toEqual([])
  })

  test('eine veraltete Änderung überschreibt nichts', async () => {
    const wg = await setUp()
    const task = await wg.add('Putzen')
    const [first, second] = await whileLocked(t.db, wg.householdId, [
      () => wg.put(task, { title: 'Bad putzen' }, 'Ben'),
      () => wg.put(task, { note: 'mit Essig' }),
    ])
    expect(first!.statusCode).toBe(200)
    expect([second!.statusCode, second!.json()]).toEqual([
      409,
      {
        error: {
          code: 'TASK_CHANGED',
          message: 'Jemand hat die Aufgabe inzwischen geändert. Schau sie dir nochmals an.',
        },
      },
    ])
    expect(await wg.open()).toEqual([listed({ ...task, version: 2, title: 'Bad putzen' })])
  })

  test('wird die Aufgabe gerade gelöscht, scheitern wartende Änderungen', async () => {
    const wg = await setUp()
    const task = await wg.add('Putzen')
    const results = await whileLocked(t.db, wg.householdId, [
      () => wg.call('DELETE', `/${task.id}`),
      () => wg.put(task, { title: 'Bad putzen' }, 'Ben'),
      () => wg.call('PUT', `/${task.id}/done`, { done: true }, 'Ben'),
    ])
    expect(results.map(code)).toEqual([[204, ''], [404, 'NOT_FOUND'], [404, 'NOT_FOUND']])
    expect([await wg.open(), (await wg.done()).tasks]).toEqual([[], []])
  })

  test('dieselbe Änderung nochmals ändert nichts, auch mit dem alten Stand', async () => {
    const wg = await setUp()
    const task = await wg.add('Putzen')
    const changed = (await wg.put(task, { title: 'Bad putzen' })).json()
    for (const version of [1, 2]) {
      const res = await wg.put(task, { title: 'Bad putzen', version })
      expect([res.statusCode, res.json()]).toEqual([200, changed])
    }
  })

  test('erledigen gelingt auch, wenn jemand gerade den Titel geändert hat', async () => {
    const wg = await setUp()
    const task = await wg.add('Putzen')
    const results = await whileLocked(t.db, wg.householdId, [
      () => wg.put(task, { title: 'Bad putzen' }),
      () => wg.call('PUT', `/${task.id}/done`, { done: true }, 'Ben'),
    ])
    expect(results.map((res) => res.statusCode)).toEqual([200, 200])
    expect(results[1]!.json()).toMatchObject({ title: 'Bad putzen', version: 2, doneByName: 'Ben' })
  })

  test('nochmals erledigen ändert weder Person noch Zeit, und die Fassung bleibt gültig', async () => {
    const wg = await setUp()
    const task = await wg.add('Putzen')
    const done = await wg.setDone(task.id, true, 'Ben')
    after(MINUTE)
    expect(await wg.setDone(task.id, true)).toEqual(done)
    const res = await wg.put(task, { title: 'Bad putzen' })
    expect([res.statusCode, res.json()]).toEqual([200, { ...done, version: 2, title: 'Bad putzen' }])
  })
})

describe('Zuständige', () => {
  test('zuständig sein kann nur, wer hier wohnt', async () => {
    const [wg, other] = [await setUp(), await setUp()]
    const task = await wg.add('Putzen')
    await wg.moveOut('Ben')
    for (const assigneeId of [wg.members.Ben.membershipId, other.members.Anna.membershipId, randomUUID()]) {
      expect(code(await wg.call('POST', '', { id: randomUUID(), title: 'x', assigneeId }))).toEqual([400, 'ASSIGNEE_NOT_ACTIVE'])
      expect(code(await wg.put(task, { assigneeId }))).toEqual([400, 'ASSIGNEE_NOT_ACTIVE'])
    }
    expect(await wg.open()).toEqual([listed(task)])
  })

  test('zieht die zuständige Person aus, bleibt die Aufgabe, und jemand anders kann sie bearbeiten', async () => {
    const wg = await setUp()
    const ben = wg.members.Ben.membershipId
    await wg.add('Putzen', { assigneeId: ben }, 'Ben')
    await wg.moveOut('Ben')
    expect(code(await wg.call('GET', '', undefined, 'Ben'))).toEqual([403, 'MOVED_OUT'])
    const [task] = await wg.open()
    expect(task).toMatchObject({ assigneeId: ben, doneAt: null })

    const kept = await wg.put(await wg.one(task!.id), { title: 'Bad putzen' })
    expect([kept.statusCode, kept.json()]).toMatchObject([200, { title: 'Bad putzen', assigneeId: ben }])
    const freed = await wg.put(kept.json(), { assigneeId: null })
    expect(freed.json().assigneeId).toBeNull()
    expect(code(await wg.put(freed.json(), { assigneeId: ben }))).toEqual([400, 'ASSIGNEE_NOT_ACTIVE'])
  })
})

describe('Erledigte', () => {
  test('Erledigte kommen in Seiten', async () => {
    const wg = await setUp()
    const createdBy = wg.members.Anna.membershipId
    // Three each at the same time, also across the end of the page.
    const rows = Array.from({ length: 51 }, (_, i) => ({
      id: randomUUID(),
      householdId: wg.householdId,
      title: `Aufgabe ${i}`,
      createdBy,
      createdAt: START,
      doneAt: new Date(START.getTime() + Math.floor((i + 1) / 3) * MINUTE),
      doneBy: createdBy,
    }))
    await t.db.insert(tasks).values(rows)
    const first = await wg.done()
    expect(first.tasks).toHaveLength(50)
    // Where the first page ended does not depend on what happens to its last task.
    await wg.setDone(first.tasks.at(-1)!.id, false)
    const second = await wg.done(first.nextCursor!)
    expect([second.tasks.length, second.nextCursor]).toEqual([1, null])
    const all = [...first.tasks, ...second.tasks]
    expect(new Set(all.map((task) => task.id)).size).toBe(51)
    const times = all.map((task) => task.doneAt!)
    expect(times).toEqual(times.toSorted().reverse())
  })

  test('was zwischen zwei Seiten erledigt wird, verschiebt nichts', async () => {
    const wg = await setUp()
    const by = wg.members.Anna.membershipId
    const row = { householdId: wg.householdId, title: 'x', createdBy: by, createdAt: START, doneAt: START, doneBy: by }
    const rows = Array.from({ length: 60 }, () => ({ ...row, id: randomUUID() }))
    await t.db.insert(tasks).values(rows)
    const late = await wg.add('Spät')
    const first = await wg.done()
    after(MINUTE)
    await wg.setDone(late.id, true)
    const second = await wg.done(first.nextCursor!)
    const seen = [...first.tasks, ...second.tasks].map((task) => task.id)
    expect(seen.toSorted()).toEqual(rows.map((task) => task.id).sort())
    expect((await wg.done()).tasks[0]?.id).toBe(late.id)
  })

  test('genau eine volle Seite hat keine weitere', async () => {
    const wg = await setUp()
    const by = wg.members.Anna.membershipId
    const row = { householdId: wg.householdId, title: 'x', createdBy: by, createdAt: START, doneAt: START, doneBy: by }
    await t.db.insert(tasks).values(Array.from({ length: 50 }, () => ({ ...row, id: randomUUID() })))
    const { tasks: page, nextCursor } = await wg.done()
    expect([page.length, nextCursor]).toEqual([50, null])
  })

  test.each(['x', '_', `2027-01-10_${randomUUID()}`, `0000-01-01T00:00:00.000Z_${randomUUID()}`, '2027-01-10T12:00:00.000Z_x'])(
    'eine kaputte Position wird abgewiesen: %s',
    async (cursor) => {
      const wg = await setUp()
      expect(code(await wg.call('GET', `/done?cursor=${cursor}`))).toEqual([400, 'VALIDATION_ERROR'])
    },
  )
})

describe('Grenzen', () => {
  test('über der Grenze TOO_MANY_TASKS, erledigen geht weiterhin', async () => {
    setLimit(2)
    const wg = await setUp()
    const payload = { id: randomUUID(), title: 'Putzen' }
    const task = (await wg.call('POST', '', payload)).json()
    // Both want the last place.
    const add = () => wg.call('POST', '', { id: randomUUID(), title: 'Kochen' })
    const results = await whileLocked(t.db, wg.householdId, [add, add])
    expect(results.map(code)).toEqual([[201, undefined], [409, 'TOO_MANY_TASKS']])
    // Nothing new, so there is no need for a place.
    expect((await wg.call('POST', '', payload)).statusCode).toBe(200)
    expect((await wg.put(task, { title: 'Bad putzen' })).statusCode).toBe(200)
    // Done ones still take up a place.
    await wg.setDone(task.id, true)
    expect(code(await add())).toEqual([409, 'TOO_MANY_TASKS'])
    await wg.call('DELETE', `/${task.id}`)
    expect((await add()).statusCode).toBe(201)
  })

  test.each([1000, 0])('höchstens 200 sind offen, beim Erfassen und beim Wiederöffnen, auch mit der Grenze %i', async (limit) => {
    setLimit(limit)
    const wg = await setUp()
    const by = wg.members.Anna.membershipId
    const row = { householdId: wg.householdId, title: 'x', createdBy: by, createdAt: START }
    await t.db.insert(tasks).values(Array.from({ length: 198 }, () => ({ ...row, id: randomUUID() })))
    const done = randomUUID()
    await t.db.insert(tasks).values({ ...row, id: done, doneAt: START, doneBy: by })
    const payload = { id: randomUUID(), title: 'Putzen' }
    const FULL = [409, 'TOO_MANY_OPEN_TASKS']
    const add = (more = payload) => wg.call('POST', '', more)
    const reopen = () => wg.call('PUT', `/${done}/done`, { done: false })
    const other = { id: randomUUID(), title: 'Kochen' }

    // All want the last two places.
    const results = await whileLocked(t.db, wg.householdId, [add, reopen, () => add(other)])
    expect(results.map(code)).toEqual([[201, undefined], [200, undefined], FULL])
    expect(await wg.open()).toHaveLength(200)
    // What exists already needs no place.
    expect([(await add()).statusCode, (await reopen()).statusCode]).toEqual([200, 200])

    await wg.setDone(done, true)
    expect((await add(other)).statusCode).toBe(201)
    expect(code(await reopen())).toEqual(FULL)
    expect((await wg.one(done)).doneAt).not.toBeNull()
    await wg.call('DELETE', `/${other.id}`)
    expect((await reopen()).statusCode).toBe(200)
  })

  /** Creates tasks, one a minute, and deletes all but the first. */
  async function withRequests(count: number) {
    const wg = await setUp()
    const payloads = Array.from({ length: count }, (_, i) => ({ id: randomUUID(), title: `Aufgabe ${i}` }))
    for (const [i, payload] of payloads.entries()) {
      after(i * MINUTE)
      expect((await wg.call('POST', '', payload)).statusCode).toBe(201)
      if (i > 0) await wg.call('DELETE', `/${payload.id}`)
    }
    const known = async () => {
      const rows = await t.db.select().from(taskRequests).where(eq(taskRequests.householdId, wg.householdId))
      return rows.map((row) => row.id).sort()
    }
    return { wg, payloads, ids: payloads.map((payload) => payload.id), known }
  }

  test('auch die Zahl der gemerkten Anfragen ist begrenzt, ausser für vorhandene Aufgaben', async () => {
    setLimit(3)
    const { wg, payloads, ids, known } = await withRequests(30)
    expect(await known()).toEqual(ids.toSorted())
    // Several at once, the oldest first, but never the one of a task that still exists.
    setLimit(2)
    after(30 * MINUTE)
    const { id } = await wg.add('Neu')
    expect(await known()).toEqual([ids[0]!, ...ids.slice(12), id].sort())
    expect((await wg.call('POST', '', payloads[0])).statusCode).toBe(200)
    expect(code(await wg.call('POST', '', payloads[12]))).toEqual([404, 'NOT_FOUND'])
  })

  test('mit 0 gibt es keine Grenze, auch nicht für gemerkte Anfragen', async () => {
    setLimit(0)
    const { wg, known } = await withRequests(12)
    await wg.add('Kochen')
    expect([(await wg.open()).length, (await known()).length]).toEqual([2, 13])
  })
})

describe('WG', () => {
  test('jede Änderung zählt als Aktivität', async () => {
    const wg = await setUp()
    let task: Task
    const writes = [
      async () => void (task = await wg.add('Putzen')),
      () => wg.put(task, { title: 'Bad putzen' }),
      () => wg.setDone(task.id, true),
      () => wg.call('DELETE', `/${task.id}`),
    ]
    for (const [i, write] of writes.entries()) {
      // Less than a day, so that the mere visit is not recorded.
      after((i + 1) * MINUTE)
      await write()
      const [household] = await t.db.select().from(households).where(eq(households.id, wg.householdId))
      expect(household?.lastActivityAt).toEqual(t.now())
    }
  })

  test('IDs gelten nur in der eigenen WG', async () => {
    const [a, b] = [await setUp(), await setUp()]
    const task = await a.add('Putzen')
    const attempts = [
      b.put(task, { title: 'x' }),
      b.call('PUT', `/${task.id}/done`, { done: true }),
      b.call('DELETE', `/${task.id}`),
    ]
    for (const res of await Promise.all(attempts)) expect(code(res)).toEqual([404, 'NOT_FOUND'])
    // The same id in another household is a different task, and nothing reveals the first one.
    expect((await b.call('POST', '', { id: task.id, title: 'Kochen' })).statusCode).toBe(201)
    expect(await a.open()).toEqual([listed(task)])
  })

  test('auch ohne Filter sind nur die eigenen Aufgaben sichtbar und änderbar', async () => {
    const [a, b] = [await setUp(), await setUp()]
    await a.add('Putzen')
    const foreign = await b.add('Kochen')
    const inA = <T>(fn: Parameters<typeof withHousehold<T>>[2]) =>
      withHousehold(t, { userId: a.members.Anna.userId, householdId: a.householdId }, fn)
    expect((await inA((tx) => tx.select().from(tasks))).map((task) => task.title)).toEqual(['Putzen'])
    await inA((tx) => tx.update(tasks).set({ title: 'x' }))
    await inA((tx) => tx.delete(tasks))
    expect([await a.open(), await b.open()]).toEqual([[], [listed(foreign)]])
    const values = { id: randomUUID(), householdId: b.householdId, title: 'x', createdBy: b.members.Anna.membershipId, createdAt: START }
    await expect(inA((tx) => tx.insert(tasks).values(values))).rejects.toMatchObject({ cause: { code: '42501' } })
  })

  test('mit der WG verschwinden auch ihre Aufgaben', async () => {
    const wg = await setUp()
    const { id } = await wg.add('Putzen', { assigneeId: wg.members.Ben.membershipId })
    await wg.setDone(id, true)
    await t.db.delete(households).where(eq(households.id, wg.householdId))
    expect(await t.db.$count(tasks, eq(tasks.householdId, wg.householdId))).toBe(0)
  })
})
