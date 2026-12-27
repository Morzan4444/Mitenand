import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { households, invites, memberships, users } from '../src/db/schema.js'
import { withHousehold } from '../src/households/access.js'
import { createHousehold, createTestApp, createUser } from './helpers.js'

let t: Awaited<ReturnType<typeof createTestApp>>

const newHousehold = () => createHousehold(t.app, ['Anna', 'Ben'])
let a: Awaited<ReturnType<typeof newHousehold>>
let b: Awaited<ReturnType<typeof newHousehold>>

beforeAll(async () => {
  t = await createTestApp({ now: new Date('2027-01-10T12:00:00Z') })
  a = await newHousehold()
  b = await newHousehold()
})
afterAll(async () => {
  await t?.close()
})

const NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Nicht gefunden.' } }
const SCOPE = '/api/v1/households/:hid'

describe('Routen unter /households/:hid', () => {
  /** Read from Fastify, so that routes added later are covered without touching this test. */
  const householdRoutes = () =>
    t.routes
      .filter((route) => /\/households\/:/.test(route.url))
      .flatMap(({ method, url }) => [method].flat().map((m) => ({ method: m as 'GET', url })))

  const request = (route: { method: 'GET'; url: string }, hid: string, headers: Record<string, string>) =>
    t.app.inject({
      method: route.method,
      url: route.url.replace(':hid', hid).replace(/:\w+/g, () => randomUUID()),
      headers,
    })

  test('die Liste der Routen ist nicht leer, und alle liegen im geschützten Bereich', () => {
    const routes = householdRoutes()
    expect(routes).toContainEqual({ method: 'GET', url: `${SCOPE}/members` })
    expect(routes).toContainEqual({ method: 'PATCH', url: `${SCOPE}/members/:mid` })
    expect(routes.filter(({ url }) => url !== SCOPE && !url.startsWith(`${SCOPE}/`))).toEqual([])
  })

  test('Fremde erhalten überall 404, gleich wie bei einer WG, die es nicht gibt', async () => {
    const { headers } = await createUser(t.app, 'Fremde')
    for (const route of householdRoutes()) {
      for (const hid of [a.householdId, randomUUID(), 'keine-uuid']) {
        const res = await request(route, hid, headers)
        expect([route, hid, res.statusCode]).toEqual([route, hid, 404])
        if (String(route.method) !== 'HEAD') expect(res.json()).toEqual(NOT_FOUND)
      }
    }
  })

  test('ohne Anmeldung überall 401', async () => {
    for (const route of householdRoutes()) {
      expect([route, (await request(route, a.householdId, {})).statusCode]).toEqual([route, 401])
    }
  })

  test('nach dem Abmelden gilt die Sitzung nirgends mehr', async () => {
    const { headers } = (await newHousehold()).members.Anna
    const logout = await t.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers })
    expect(logout.statusCode).toBe(204)
    for (const route of householdRoutes()) {
      expect([route, (await request(route, a.householdId, headers)).statusCode]).toEqual([route, 401])
    }
  })

  test('schreiben kann mit dem Cookie nur die eigene Seite, und nur im Namen der angezeigten Person', async () => {
    const { headers, userId } = a.members.Anna
    const cookie = `wg_session=${headers.authorization.replace('Bearer ', '')}`
    const own = { cookie, origin: new URL(t.config.PUBLIC_URL).origin }
    const refused: [Record<string, string>, number, string][] = [
      [{ cookie }, 403, 'FOREIGN_ORIGIN'],
      [{ cookie, origin: 'null' }, 403, 'FOREIGN_ORIGIN'],
      [{ cookie, origin: 'https://evil.example' }, 403, 'FOREIGN_ORIGIN'],
      [{ ...own, 'x-acting-user': b.members.Anna.userId }, 409, 'OTHER_USER'],
    ]
    const writing = householdRoutes().filter(({ method }) => !['GET', 'HEAD'].includes(method))
    for (const url of ['/shopping', '/shopping/:id', '/shopping/remove', '/tasks', '/tasks/:id', '/tasks/:id/done']) {
      expect(writing.map((route) => route.url)).toContain(SCOPE + url)
    }
    for (const route of writing) {
      for (const [sent, status, code] of refused) {
        const res = await request(route, a.householdId, sent)
        expect([route, sent, res.statusCode, res.json().error.code]).toEqual([route, sent, status, code])
        expect(res.headers).not.toHaveProperty('access-control-allow-origin')
      }
    }
    // The same request from the own page gets further.
    const allowed = { ...own, 'x-acting-user': userId }
    expect((await request({ method: 'POST' as 'GET', url: `${SCOPE}/shopping` }, a.householdId, allowed)).statusCode).toBe(400)
  })

  test('nach abgeschlossener Schlussabrechnung überall 404', async () => {
    const own = await newHousehold()
    const { membershipId, headers } = own.members.Ben
    await t.db
      .update(memberships)
      .set({ joinedOn: '2027-01-01', leftOn: '2027-01-05', closedAt: t.now() })
      .where(eq(memberships.id, membershipId))
    for (const route of householdRoutes()) {
      expect([route, (await request(route, own.householdId, headers)).statusCode]).toEqual([route, 404])
    }
    expect((await t.app.inject({ url: '/api/v1/households', headers })).json()).toEqual([])
  })

  test('Ausgezogene erhalten überall 403, ausser für die eigene Schlussabrechnung und ihre Buchungen', async () => {
    const own = await newHousehold()
    const { membershipId, headers } = own.members.Ben
    await t.db
      .update(memberships)
      .set({ joinedOn: '2027-01-01', leftOn: '2027-01-05' })
      .where(eq(memberships.id, membershipId))

    const id = randomUUID()
    const split = { mode: 'equal', memberIds: [membershipId] }
    const expense = { date: '2027-01-02', description: 'x', amount: 1, payerId: membershipId, split }
    // Valid input for every route that needs some: a new route without it fails with 400 here.
    const payloads: Record<string, object> = {
      'PATCH ': { name: 'x' },
      'PATCH /members/:mid': { role: 'admin' },
      'PUT /members/:mid/exit': { leftOn: '2027-01-05' },
      'POST /members/:mid/write-off': { id, amount: 1, split },
      'POST /members/:mid/waive': { id, amount: 1, split },
      'POST /expenses': { id, ...expense },
      'POST /payments': { id, amount: 1, payerId: randomUUID(), toId: randomUUID() },
      'PUT /entries/:id': { kind: 'expense', version: 1, ...expense },
      'POST /recurring': { ...expense, id, rhythm: { unit: 'month', interval: 1 }, startOn: '2027-01-10' },
      'PATCH /recurring/:id': { amount: 1 },
      'POST /shopping': { id, name: 'x' },
      'PATCH /shopping/:id': { checked: true },
      'POST /shopping/remove': { ids: [id] },
      'POST /tasks': { id, title: 'x' },
      'PUT /tasks/:id': { version: 1, title: 'x', note: '', assigneeId: null, dueOn: null },
      'PUT /tasks/:id/done': { done: true },
    }
    const queries: Record<string, string> = {
      'DELETE /entries/:id': '?version=1',
      'POST /entries/:id/receipts': `?id=${id}`,
    }
    // Admitted, and only then refused because of the unknown people in the request.
    const open: Record<string, number> = {
      'GET /members/:mid/settlement': 404,
      'HEAD /members/:mid/settlement': 404,
      'GET /entries/:id': 404,
      'HEAD /entries/:id': 404,
      'DELETE /entries/:id': 404,
      'POST /members/:mid/waive': 404,
      'POST /payments': 400,
    }
    const seen = []
    for (const route of householdRoutes()) {
      const name = `${route.method} ${route.url.slice(SCOPE.length)}`
      const res = await t.app.inject({
        method: route.method,
        url: route.url.replace(':hid', own.householdId).replace(/:\w+/g, () => randomUUID()) + (queries[name] ?? ''),
        headers,
        ...(payloads[name] && { payload: payloads[name] }),
      })
      expect([name, res.statusCode]).toEqual([name, open[name] ?? 403])
      seen.push(name)
    }
    expect(seen).toEqual(expect.arrayContaining([open, payloads, queries].flatMap(Object.keys)))
  })

  test('auch eine ungültige oder kaputte Eingabe verrät Fremden nichts', async () => {
    const { headers } = await createUser(t.app, 'Fremde')
    for (const payload of ['{}', '{']) {
      const res = await t.app.inject({
        method: 'PATCH',
        url: `/api/v1/households/${a.householdId}`,
        headers: { ...headers, 'content-type': 'application/json' },
        payload,
      })
      expect([res.statusCode, res.json()]).toEqual([404, NOT_FOUND])
    }
  })

  test('mit IDs von Einträgen, Aufgaben und Personen einer anderen WG geschieht über die eigene nichts', async () => {
    const call = (wg: typeof a, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, payload?: object) =>
      t.app.inject({
        method,
        url: `/api/v1/households/${wg.householdId}${path}`,
        headers: wg.members.Anna.headers,
        ...(payload && { payload }),
      })
    const [item, task, done] = [randomUUID(), randomUUID(), randomUUID()]
    await call(b, 'POST', '/shopping', { id: item, name: 'Geheimes' })
    await call(b, 'POST', '/tasks', { id: task, title: 'Geheimes' })
    await call(b, 'POST', '/tasks', { id: done, title: 'Geheimes' })
    await call(b, 'PUT', `/tasks/${done}/done`, { done: true })
    const all = async () => [
      (await call(b, 'GET', '/shopping')).json(),
      (await call(b, 'GET', '/tasks')).json(),
      (await call(b, 'GET', '/tasks/done')).json(),
    ]
    const before = await all()
    expect(before).toMatchObject([{ items: [{ id: item }] }, { tasks: [{ id: task }] }, { tasks: [{ id: done }] }])

    const content = { version: 1, title: 'x', note: '', assigneeId: null, dueOn: null }
    const assigneeId = b.members.Ben.membershipId
    const own = randomUUID()
    expect((await call(a, 'POST', '/tasks', { id: own, title: 'Eigenes' })).statusCode).toBe(201)
    const attempts = [
      { res: await call(a, 'PATCH', `/shopping/${item}`, { checked: true }), status: 404 },
      { res: await call(a, 'POST', '/shopping/remove', { ids: [item] }), status: 204 },
      ...(await Promise.all(
        [task, done].flatMap((id) => [
          call(a, 'GET', `/tasks/${id}`),
          call(a, 'PUT', `/tasks/${id}`, content),
          call(a, 'PUT', `/tasks/${id}/done`, { done: id === task }),
          call(a, 'DELETE', `/tasks/${id}`),
        ]),
      )).map((res) => ({ res, status: 404 })),
      // The same answer as for somebody who does not exist.
      { res: await call(a, 'POST', '/tasks', { id: randomUUID(), title: 'x', assigneeId }), status: 400 },
      { res: await call(a, 'PUT', `/tasks/${own}`, { ...content, assigneeId }), status: 400 },
      // A forged position between the pages.
      { res: await call(a, 'GET', `/tasks/done?cursor=2030-01-01T00:00:00.000Z_${done}`), status: 200 },
    ]
    for (const { res, status } of attempts) {
      expect([res.statusCode, res.body]).toEqual([status, expect.not.stringContaining('Geheimes')])
    }
    expect(await all()).toEqual(before)
  })

  test('Admins erreichen über ihre eigene WG nichts aus einer anderen', async () => {
    const { headers } = a.members.Anna
    const [invite] = await t.db.select().from(invites).where(eq(invites.householdId, b.householdId))
    const own = `/api/v1/households/${a.householdId}`
    const patch = await t.app.inject({
      method: 'PATCH',
      url: `${own}/members/${b.members.Ben.membershipId}`,
      headers,
      payload: { role: 'admin' },
    })
    const revoke = await t.app.inject({ method: 'DELETE', url: `${own}/invites/${invite!.id}`, headers })
    const malformed = await t.app.inject({ method: 'DELETE', url: `${own}/invites/1`, headers })
    for (const res of [patch, revoke, malformed]) expect([res.statusCode, res.json()]).toEqual([404, NOT_FOUND])
    const [ben] = await t.db.select().from(memberships).where(eq(memberships.id, b.members.Ben.membershipId))
    expect(ben?.role).toBe('member')
    const [untouched] = await t.db.select().from(invites).where(eq(invites.id, invite!.id))
    expect(untouched?.revokedAt).toBeNull()
  })
})

describe('withHousehold', () => {
  const anna = () => ({ userId: a.members.Anna.userId, householdId: a.householdId })
  const nothing = async () => {}

  test('übergibt die eigene Mitgliedschaft und das Ergebnis', async () => {
    expect(await withHousehold(t, anna(), async (_tx, me) => me)).toMatchObject({
      id: a.members.Anna.membershipId,
      householdId: a.householdId,
      role: 'admin',
    })
  })

  test('Ausgezogene: 403, ausser mit allow «any», aber nie mit Adminrechten', async () => {
    const own = await newHousehold()
    const { membershipId, userId } = own.members.Anna
    await t.db
      .update(memberships)
      .set({ joinedOn: '2027-01-01', leftOn: '2027-01-09' })
      .where(eq(memberships.id, membershipId))
    const ctx = { userId, householdId: own.householdId }
    await expect(withHousehold(t, ctx, nothing)).rejects.toMatchObject({ statusCode: 403, code: 'MOVED_OUT' })
    expect(await withHousehold(t, { ...ctx, allow: 'any' }, async (_tx, me) => me.id)).toBe(membershipId)
    await expect(withHousehold(t, { ...ctx, allow: 'any', admin: true }, nothing)).rejects.toMatchObject({
      statusCode: 403,
    })
    const res = await t.app.inject({
      url: `/api/v1/households/${own.householdId}/members`,
      headers: own.members.Anna.headers,
    })
    expect(res.statusCode).toBe(403)
  })

  test.each([
    ['Fremde', () => ({ ...anna(), householdId: b.householdId })],
    ['unbekannte WG', () => ({ ...anna(), householdId: randomUUID() })],
    ['ungültige ID', () => ({ ...anna(), householdId: "' or true --" })],
  ])('%s: 404', async (_, ctx) => {
    const fn = vi.fn()
    await expect(withHousehold(t, ctx(), fn)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' })
    expect(fn).not.toHaveBeenCalled()
  })

  test('A und B abwechselnd auf einer einzigen Verbindung vermischen sich nicht', async () => {
    const db = drizzle({ client: new pg.Pool({ connectionString: t.config.DATABASE_URL, max: 1 }) })
    onTestFinished(() => db.$client.end())
    const deps = { db, now: t.now }
    const connection = async () =>
      (await db.execute(sql`
        select pg_backend_pid() as pid, current_user as role, current_setting('app.household_id', true) as household`))
        .rows[0]
    const before = await connection()

    for (let i = 0; i < 4; i++) {
      const own = i % 2 ? b : a
      const ctx = { userId: own.members.Ben.userId, householdId: own.householdId }
      const seen = await withHousehold(deps, ctx, (tx) => tx.select().from(memberships))
      expect(new Set(seen.map((m) => m.householdId))).toEqual(new Set([own.householdId]))
      const failing = withHousehold(deps, ctx, async (tx) => {
        await tx.execute(sql`select 1 / 0`)
      })
      await expect(failing).rejects.toThrow()

      const after = await connection()
      expect(after).toMatchObject({ pid: before?.pid, role: before?.role })
      expect(after?.household || null).toBeNull()
    }
  })
})

describe('Row-Level Security', () => {
  const inA = <T>(fn: Parameters<typeof withHousehold<T>>[2]) =>
    withHousehold(t, { userId: a.members.Anna.userId, householdId: a.householdId }, fn)

  test('Abfragen ohne Filter liefern nur Zeilen der eigenen WG', async () => {
    const [seen, own, codes] = await inA(async (tx) => [
      (await tx.execute(sql`select * from memberships`)).rows,
      await tx.select().from(households),
      await tx.select().from(invites),
    ])
    expect(seen.map((m) => m.household_id)).toEqual([a.householdId, a.householdId])
    expect(own.map((h) => h.id)).toEqual([a.householdId])
    expect(codes.map((i) => i.householdId)).toEqual([a.householdId])
  })

  test('Schreiben in eine andere WG ist unmöglich', async () => {
    const changed = await inA((tx) =>
      tx.update(memberships).set({ role: 'admin' }).where(eq(memberships.householdId, b.householdId)).returning(),
    )
    expect(changed).toEqual([])
    const insert = inA((tx) =>
      tx.insert(invites).values({ householdId: b.householdId, code: 'fremd', expiresAt: t.now() }),
    )
    await expect(insert).rejects.toMatchObject({ cause: { code: '42501' } })
  })

  test('ohne gesetzte WG ist nichts sichtbar', async () => {
    const rows = await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role wgapp_app`)
      return tx.select().from(memberships)
    })
    expect(rows).toEqual([])
  })

  test('Namen sind nur von Personen aus der eigenen WG lesbar, auch von ausgezogenen', async () => {
    const own = await newHousehold()
    await t.db
      .update(memberships)
      .set({ joinedOn: '2027-01-01', leftOn: '2027-01-05', closedAt: t.now() })
      .where(eq(memberships.id, own.members.Ben.membershipId))
    const ctx = { userId: own.members.Anna.userId, householdId: own.householdId }
    const seen = await withHousehold(t, ctx, (tx) => tx.select({ id: users.id }).from(users))
    expect(seen.map((u) => u.id).sort()).toEqual([own.members.Anna.userId, own.members.Ben.userId].sort())
    const outside = await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role wgapp_app`)
      return tx.select({ id: users.id }).from(users)
    })
    expect(outside).toEqual([])
  })

  test('E-Mail-Adressen und Sitzungen sind innerhalb einer WG nicht lesbar', async () => {
    expect(await inA((tx) => tx.select({ name: users.name }).from(users).limit(1))).toHaveLength(1)
    for (const query of [sql`select email from users`, sql`select * from sessions`]) {
      await expect(inA((tx) => tx.execute(query))).rejects.toMatchObject({ cause: { code: '42501' } })
    }
  })

  test('jede Tabelle und jede Sicht ist geschützt oder ausdrücklich ohne WG-Bezug', async () => {
    // Add a table here only if its rows belong to no household.
    const global = ['email_outbox', 'email_tokens', 'job_runs', 'operator_warnings', 'schema_migrations', 'sessions', 'storage_usage', 'throttles']
    const condition = (column: string) =>
      `(${column} = (NULLIF(current_setting('app.household_id'::text, true), ''::text))::uuid)`

    const { rows } = await t.db.execute<{ name: string; scoped: boolean; protected: boolean; policies: string[] }>(sql`
      select c.relname as name,
             c.relrowsecurity and c.relforcerowsecurity as protected,
             exists (select from pg_attribute where attrelid = c.oid and attname = 'household_id' and not attisdropped)
               as scoped,
             array(select concat_ws(' ', p.polcmd, pg_get_expr(p.polqual, c.oid), pg_get_expr(p.polwithcheck, c.oid))
                   from pg_policy p where p.polrelid = c.oid) as policies
      from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
      order by c.relname`)

    const isGlobal = (row: (typeof rows)[number]) => global.includes(row.name) && !row.scoped
    expect(rows.filter(isGlobal).map((row) => row.name)).toEqual(global)
    // Has no household of its own, but is only visible through memberships.
    const people = rows.find((row) => row.name === 'users')
    expect(people).toMatchObject({ protected: true, policies: [expect.stringMatching(/^r .*memberships/s)] })
    const scoped = rows.filter((row) => !isGlobal(row) && row !== people)
    expect(scoped.map((row) => row.name)).toEqual(expect.arrayContaining(['entries', 'entry_history', 'entry_shares', 'households', 'invites', 'memberships', 'receipts', 'shopping_items', 'task_requests', 'tasks']))
    for (const { name, protected: isProtected, policies } of scoped) {
      const column = name === 'households' ? 'id' : 'household_id'
      expect({ name, isProtected, policies }).toEqual({
        name,
        isProtected: true,
        policies: [`* ${condition(column)}`],
      })
    }
  })
})
