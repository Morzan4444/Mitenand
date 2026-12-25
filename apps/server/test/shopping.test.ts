import { randomUUID } from 'node:crypto'
import { and, eq, isNotNull } from 'drizzle-orm'
import { households, memberships, sessions, shoppingItems } from '../src/db/schema.js'
import { withHousehold } from '../src/households/access.js'
import { purgeRemovedItems } from '../src/shopping/service.js'
import { DAY, MINUTE } from '../src/units.js'
import { createHousehold, createTestApp, TEST_PASSWORD, whileLocked } from './helpers.js'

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
const after = (ms: number) => t.setNow(new Date(START.getTime() + ms))

function setLimit(limit: number) {
  const before = t.config.LIMIT_SHOPPING_ITEMS
  t.config.LIMIT_SHOPPING_ITEMS = limit
  onTestFinished(() => void (t.config.LIMIT_SHOPPING_ITEMS = before))
}

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben'])
  await t.db.update(sessions).set({ expiresAt: new Date('2030-01-01') })
  const call = (method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object, as: Name = 'Anna') =>
    t.app.inject({
      method,
      url: `/api/v1/households/${householdId}/shopping${path}`,
      headers: members[as].headers,
      ...(payload && { payload }),
    })
  const ofHousehold = eq(shoppingItems.householdId, householdId)
  return {
    householdId,
    members,
    call,
    async add(name: string, more: object = {}, as: Name = 'Anna') {
      const id = randomUUID()
      const res = await call('POST', '', { id, name, ...more }, as)
      expect([res.statusCode, res.json().item?.id]).toEqual([201, id])
      return id
    },
    async change(id: string, changes: object, as: Name = 'Anna') {
      const res = await call('PATCH', `/${id}`, changes, as)
      expect(res.statusCode).toBe(200)
      return res.json()
    },
    async remove(...ids: string[]) {
      expect((await call('POST', '/remove', { ids })).statusCode).toBe(204)
    },
    list: async (as: Name = 'Anna') => (await call('GET', '', undefined, as)).json().items,
    async names() {
      return (await this.list()).map((item: { name: string }) => item.name)
    },
    /** With the removed ones. */
    stored: async () => (await t.db.select().from(shoppingItems).where(ofHousehold)).map((item) => item.name).sort(),
    lastActivity: async () =>
      (await t.db.select().from(households).where(eq(households.id, householdId)))[0]?.lastActivityAt,
  }
}

const NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Nicht gefunden.' } }

describe('Liste', () => {
  test('Hinzufügen, abhaken und entfernen sehen alle', async () => {
    const wg = await setUp()
    const id = await wg.add('Milch', { quantity: '2 l' })
    const open = {
      id,
      name: 'Milch',
      quantity: '2 l',
      addedBy: wg.members.Anna.membershipId,
      addedByName: 'Anna',
      createdAt: START.toISOString(),
      checkedAt: null,
      checkedByName: null,
    }
    expect(await wg.list('Ben')).toEqual([open])

    after(MINUTE)
    const checked = { ...open, checkedAt: new Date(START.getTime() + MINUTE).toISOString(), checkedByName: 'Ben' }
    expect(await wg.change(id, { checked: true }, 'Ben')).toEqual(checked)
    expect(await wg.list()).toEqual([checked])

    await wg.remove(id)
    expect(await wg.list('Ben')).toEqual([])
  })

  test('offene in der Reihenfolge des Hinzufügens, danach abgehakte, neuste zuerst', async () => {
    const wg = await setUp()
    const ids: Record<string, string> = {}
    for (const [i, name] of ['A', 'B', 'C', 'D', 'E'].entries()) {
      after(i * MINUTE)
      ids[name] = await wg.add(name)
    }
    for (const [i, name] of ['D', 'A', 'C'].entries()) {
      after((10 + i) * MINUTE)
      await wg.change(ids[name]!, { checked: true })
    }
    expect(await wg.names()).toEqual(['B', 'E', 'C', 'A', 'D'])
  })

  test('die Menge ist freiwillig und lässt sich leeren', async () => {
    const wg = await setUp()
    for (const more of [{}, { quantity: '' }, { quantity: '  ' }, { quantity: null }]) await wg.add('Brot', more)
    const id = await wg.add('Milch', { quantity: ' 2 l ' })
    expect((await wg.list()).map((item: { quantity: string | null }) => item.quantity).sort()).toEqual(['2 l', null, null, null, null])
    expect(await wg.change(id, { name: 'Hafermilch' })).toMatchObject({ quantity: '2 l' })
    expect(await wg.change(id, { quantity: '' })).toMatchObject({ name: 'Hafermilch', quantity: null })
  })

  test.each([
    ['POST', '', { name: '' }, 'VALIDATION_ERROR'],
    ['POST', '', { name: 'x'.repeat(101) }, 'VALIDATION_ERROR'],
    ['POST', '', { name: 'x', quantity: 'x'.repeat(41) }, 'VALIDATION_ERROR'],
    ['POST', '', { name: '\u200b' }, 'UNREADABLE_TEXT'],
    ['POST', '', { name: 'x', quantity: '\u200b' }, 'UNREADABLE_TEXT'],
    ['PATCH', `/${randomUUID()}`, {}, 'VALIDATION_ERROR'],
    ['PATCH', `/${randomUUID()}`, { name: ' ' }, 'VALIDATION_ERROR'],
    ['POST', '/remove', { ids: [] }, 'VALIDATION_ERROR'],
    ['POST', '/remove', { ids: Array.from({ length: 301 }, () => randomUUID()) }, 'VALIDATION_ERROR'],
  ] as const)('%s /shopping%s mit ungültiger Eingabe (%#)', async (method, path, payload, code) => {
    const wg = await setUp()
    const res = await wg.call(method, path, path === '' ? { id: randomUUID(), ...payload } : payload)
    expect([res.statusCode, res.json().error.code]).toEqual([400, code])
  })
})

describe('Wiederholte und gleichzeitige Anfragen', () => {
  test('dieselbe Anfrage zweimal ergibt einen Eintrag', async () => {
    const wg = await setUp()
    const payload = { id: randomUUID(), name: 'Milch' }
    const first = await wg.call('POST', '', payload)
    after(MINUTE)
    const second = await wg.call('POST', '', payload)
    expect([first.statusCode, second.statusCode]).toEqual([201, 200])
    expect(second.json()).toEqual(first.json())
    expect(await wg.list()).toHaveLength(1)
  })

  test('auch gleichzeitig, und eine Wiederholung macht spätere Änderungen nicht rückgängig', async () => {
    const wg = await setUp()
    const payload = { id: randomUUID(), name: 'Milch' }
    const add = () => wg.call('POST', '', payload)
    const results = await whileLocked(t.db, wg.householdId, [add, add])
    expect(results.map((res) => res.statusCode)).toEqual([201, 200])
    await wg.change(payload.id, { name: 'Hafermilch', checked: true }, 'Ben')
    const repeated = await add()
    expect([repeated.statusCode, repeated.json().item]).toMatchObject([200, { name: 'Hafermilch', checkedByName: 'Ben' }])
    expect(await wg.names()).toEqual(['Hafermilch'])
  })

  test('ein entfernter Eintrag kommt durch eine wiederholte Anfrage nicht zurück', async () => {
    const wg = await setUp()
    const payload = { id: randomUUID(), name: 'Milch' }
    await wg.call('POST', '', payload)
    await wg.remove(payload.id)
    const res = await wg.call('POST', '', payload)
    expect([res.statusCode, res.json()]).toEqual([200, { item: null }])
    expect(await wg.list()).toEqual([])
  })

  test('Umbenennen und gleichzeitiges Abhaken heben sich nicht auf', async () => {
    const wg = await setUp()
    const id = await wg.add('Milch', { quantity: '2 l' })
    const results = await whileLocked(t.db, wg.householdId, [
      () => wg.call('PATCH', `/${id}`, { name: 'Hafermilch' }, 'Anna'),
      () => wg.call('PATCH', `/${id}`, { checked: true }, 'Ben'),
    ])
    expect(results.map((res) => res.statusCode)).toEqual([200, 200])
    expect(await wg.list()).toMatchObject([{ name: 'Hafermilch', quantity: '2 l', checkedByName: 'Ben' }])
  })

  test('die spätere Änderung gilt', async () => {
    const wg = await setUp()
    const id = await wg.add('Milch')
    await wg.change(id, { name: 'Hafermilch' }, 'Ben')
    await wg.change(id, { name: 'Sojamilch' }, 'Anna')
    expect(await wg.names()).toEqual(['Sojamilch'])
  })

  test('abhaken und wieder zurücknehmen', async () => {
    const wg = await setUp()
    const id = await wg.add('Milch')
    await wg.change(id, { checked: true })
    for (let i = 0; i < 2; i++) {
      expect(await wg.change(id, { checked: false }, 'Ben')).toMatchObject({ checkedAt: null, checkedByName: null })
    }
  })

  test('wer schon Abgehaktes abhakt, ändert weder Person noch Zeit', async () => {
    const wg = await setUp()
    const id = await wg.add('Milch')
    const first = await wg.change(id, { checked: true }, 'Ben')
    after(MINUTE)
    expect(await wg.change(id, { checked: true }, 'Anna')).toEqual(first)
    expect(await wg.change(id, { checked: true, name: 'Rahm' }, 'Anna')).toEqual({ ...first, name: 'Rahm' })
  })

  test('entfernt wird nur, was genannt ist', async () => {
    const wg = await setUp()
    const [milk, bread] = [await wg.add('Milch'), await wg.add('Brot')]
    await wg.change(milk, { checked: true })
    const [checked, removed] = await whileLocked(t.db, wg.householdId, [
      () => wg.call('PATCH', `/${bread}`, { checked: true }, 'Ben'),
      () => wg.call('POST', '/remove', { ids: [milk] }, 'Anna'),
    ])
    expect([checked?.statusCode, removed?.statusCode]).toEqual([200, 204])
    expect(await wg.list()).toMatchObject([{ name: 'Brot', checkedByName: 'Ben' }])
  })

  test('Entfernen übergeht Unbekanntes und schon Entferntes, das seine Zeit behält', async () => {
    const wg = await setUp()
    const [milk, bread] = [await wg.add('Milch'), await wg.add('Brot')]
    await wg.remove(milk)
    after(DAY)
    await wg.remove(milk, randomUUID(), bread.toUpperCase(), bread)
    expect(await wg.list()).toEqual([])
    const rows = await t.db.select().from(shoppingItems).where(eq(shoppingItems.householdId, wg.householdId))
    const removedAt = Object.fromEntries(rows.map((row) => [row.name, row.removedAt]))
    expect(removedAt).toEqual({ Milch: START, Brot: new Date(START.getTime() + DAY) })
  })

  test('Entferntes und Unbekanntes lässt sich nicht ändern', async () => {
    const wg = await setUp()
    const id = await wg.add('Milch')
    await wg.remove(id)
    for (const unknown of [id, randomUUID(), 'keine-uuid']) {
      const res = await wg.call('PATCH', `/${unknown}`, { checked: true })
      expect([res.statusCode, res.json()]).toEqual([404, NOT_FOUND])
    }
  })
})

describe('Grenzen', () => {
  test('über der Grenze LIST_FULL, nach dem Entfernen ist wieder Platz', async () => {
    setLimit(2)
    const wg = await setUp()
    const milk = { id: randomUUID(), name: 'Milch' }
    await wg.call('POST', '', milk)
    // Both want the last place.
    const results = await whileLocked(t.db, wg.householdId, [
      () => wg.call('POST', '', { id: randomUUID(), name: 'Brot' }),
      () => wg.call('POST', '', { id: randomUUID(), name: 'Käse' }),
    ])
    expect(results.map((res) => res.statusCode)).toEqual([201, 409])
    expect(results[1]?.json()).toEqual({
      error: { code: 'LIST_FULL', message: 'Die Liste ist voll. Entferne zuerst abgehakte Einträge.' },
    })
    // Nothing new, so there is no need for a place.
    expect((await wg.call('POST', '', milk)).statusCode).toBe(200)
    // Checked ones still take up a place.
    await wg.change(milk.id, { checked: true })
    expect((await wg.call('POST', '', { id: randomUUID(), name: 'Käse' })).statusCode).toBe(409)
    await wg.remove(milk.id)
    await wg.add('Käse')
    expect(await wg.names()).toHaveLength(2)
  })

  test('sinkt die Grenze unter die Zahl der Einträge, bleiben sie nutzbar, und neue gehen erst wieder darunter', async () => {
    const wg = await setUp()
    const ids = []
    for (const name of ['Milch', 'Brot', 'Eier', 'Käse']) ids.push(await wg.add(name))
    const [milk, bread, eggs] = ids as [string, string, string]
    // Two marks of removed items, which must not count for the places.
    for (const name of ['Alt', 'Älter']) await wg.remove(await wg.add(name))
    setLimit(2)
    const salt = { id: randomUUID(), name: 'Salz' }
    const addSalt = async () => (await wg.call('POST', '', salt)).statusCode
    expect(await addSalt()).toBe(409)
    expect((await wg.call('POST', '', { id: milk, name: 'Milch' })).statusCode).toBe(200)
    await wg.change(milk, { checked: true })
    await wg.change(bread, { name: 'Ruchbrot' })
    expect((await wg.names()).sort()).toEqual(['Eier', 'Käse', 'Milch', 'Ruchbrot'])
    await wg.remove(milk, bread)
    expect(await addSalt()).toBe(409)
    await wg.remove(eggs)
    expect(await addSalt()).toBe(201)
    expect((await wg.names()).sort()).toEqual(['Käse', 'Salz'])
  })

  test('auch Entferntes ist begrenzt', async () => {
    setLimit(1)
    const wg = await setUp()
    const names = Array.from({ length: 13 }, (_, i) => `Eintrag ${String(i).padStart(2, '0')}`)
    for (const [i, name] of names.entries()) {
      after(i * MINUTE)
      const id = await wg.add(name)
      expect((await wg.stored()).length).toBeLessThanOrEqual(10)
      if (name !== names.at(-1)) await wg.remove(id)
    }
    expect(await wg.stored()).toEqual(names.slice(-10))
    expect(await wg.names()).toEqual(names.slice(-1))
  })

  test('mit 0 gibt es keine Grenze, auch nicht für Entferntes', async () => {
    setLimit(0)
    const wg = await setUp()
    for (let i = 0; i < 12; i++) await wg.remove(await wg.add(`Eintrag ${i}`))
    await wg.add('Milch')
    await wg.add('Brot')
    expect(await wg.stored()).toHaveLength(14)
  })

  test('60 Tage nach dem Entfernen löscht der Job den Eintrag', async () => {
    const wg = await setUp()
    await wg.remove(await wg.add('Milch'))
    await wg.add('Brot')
    after(59 * DAY)
    await purgeRemovedItems(t)
    expect(await wg.stored()).toEqual(['Brot', 'Milch'])
    after(61 * DAY)
    await purgeRemovedItems(t)
    expect(await wg.stored()).toEqual(['Brot'])
  })
})

describe('WG', () => {
  test('jede Änderung der Liste zählt als Aktivität', async () => {
    const wg = await setUp()
    let id = ''
    const writes = [
      async () => void (id = await wg.add('Milch')),
      () => wg.change(id, { checked: true }),
      () => wg.remove(id),
    ]
    for (const [i, write] of writes.entries()) {
      // Less than a day, so that the mere visit is not recorded.
      after((i + 1) * MINUTE)
      await write()
      expect(await wg.lastActivity()).toEqual(t.now())
    }
  })

  test('nach dem Löschen eines Kontos bleiben die Einträge, aber ohne den Namen', async () => {
    const wg = await setUp()
    await wg.add('Milch', {}, 'Ben')
    await wg.change(await wg.add('Brot'), { checked: true }, 'Ben')
    const { headers } = wg.members.Ben
    const deletion = { method: 'DELETE', url: '/api/v1/me', headers, payload: { password: TEST_PASSWORD } } as const
    expect((await t.app.inject(deletion)).statusCode).toBe(204)
    expect(await wg.list()).toMatchObject([
      { name: 'Milch', addedByName: 'Ehemaliges Mitglied', checkedByName: null },
      { name: 'Brot', addedByName: 'Anna', checkedByName: 'Ehemaliges Mitglied' },
    ])
    expect((await wg.call('GET', '')).body).not.toContain('Ben')
  })

  test('IDs gelten nur in der eigenen WG', async () => {
    const [a, b] = [await setUp(), await setUp()]
    const id = await a.add('Milch')
    expect((await b.call('PATCH', `/${id}`, { checked: true })).statusCode).toBe(404)
    await b.remove(id)
    // The same id in another household is a different item, and nothing reveals the first one.
    expect((await b.call('POST', '', { id, name: 'Brot' })).statusCode).toBe(201)
    expect(await a.list()).toMatchObject([{ name: 'Milch', checkedAt: null }])
    expect(await b.names()).toEqual(['Brot'])
  })

  test('auch ohne Filter ist nur die eigene Liste sichtbar und änderbar', async () => {
    const [a, b] = [await setUp(), await setUp()]
    await a.add('Milch')
    await b.add('Brot')
    const inA = <T>(fn: Parameters<typeof withHousehold<T>>[2]) =>
      withHousehold(t, { userId: a.members.Anna.userId, householdId: a.householdId }, fn)
    expect((await inA((tx) => tx.select().from(shoppingItems))).map((item) => item.name)).toEqual(['Milch'])
    await inA((tx) => tx.update(shoppingItems).set({ removedAt: START }))
    await inA((tx) => tx.delete(shoppingItems))
    expect([await a.stored(), await b.stored()]).toEqual([[], ['Brot']])
    const values = { id: randomUUID(), householdId: b.householdId, name: 'x', addedBy: b.members.Anna.membershipId, createdAt: START }
    await expect(inA((tx) => tx.insert(shoppingItems).values(values))).rejects.toMatchObject({ cause: { code: '42501' } })
  })

  test('nach dem Auszug bleiben Einträge und Namen für die anderen', async () => {
    const wg = await setUp()
    await wg.change(await wg.add('Milch', {}, 'Ben'), { checked: true }, 'Ben')
    await t.db
      .update(memberships)
      .set({ joinedOn: '2027-01-01', leftOn: '2027-01-05' })
      .where(eq(memberships.id, wg.members.Ben.membershipId))
    expect((await wg.call('GET', '', undefined, 'Ben')).json().error.code).toBe('MOVED_OUT')
    expect(await wg.list()).toMatchObject([{ addedByName: 'Ben', checkedByName: 'Ben' }])
  })

  test('mit der WG verschwindet auch ihre Liste', async () => {
    const wg = await setUp()
    await wg.remove(await wg.add('Milch'))
    await wg.change(await wg.add('Brot'), { checked: true })
    const removed = and(eq(shoppingItems.householdId, wg.householdId), isNotNull(shoppingItems.removedAt))
    expect(await t.db.$count(shoppingItems, removed)).toBe(1)
    await t.db.delete(households).where(eq(households.id, wg.householdId))
    expect(await wg.stored()).toEqual([])
  })
})
