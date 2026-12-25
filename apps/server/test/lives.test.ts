import { randomUUID } from 'node:crypto'
import * as fc from 'fast-check'
import { and, eq, isNotNull } from 'drizzle-orm'
import { memberships, sessions } from '../src/db/schema.js'
import { inHousehold } from '../src/households/access.js'
import { loadBalances } from '../src/ledger/balances.js'
import { bookDueExpenses } from '../src/recurring/service.js'
import { createTestApp, createUser, TEST_PASSWORD } from './helpers.js'

// The design asks for it: many random lives of a household, through the real API. Whatever happens,
// the balances add up to 0, and nobody's balance changes because somebody comes or goes.

const START = Date.parse('2027-01-10T12:00:00Z')
const DAY = 24 * 3_600_000
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8]
const STEPS = 90

const ALL_STEPS = [
  ...['Ausgabe', 'nachgetragene Ausgabe', 'Zahlung', 'Änderung', 'Löschung'],
  ...['wiederkehrende Ausgabe', 'Fortsetzung', 'Zeit vergeht', 'automatische Buchungen'],
  ...['Einzug', 'Rückkehr', 'Auszug', 'zurückgenommener Auszug', 'Rolle', 'gelöschtes Konto'],
  ...['Ausgleich', 'Abschreibung', 'Verzicht', 'Abschluss'],
]

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  const env = { LIMIT_HOUSEHOLDS_TOTAL: 0, LIMIT_EMAILS_PER_DAY: 0 }
  t = await createTestApp({ now: new Date(START), env })
})
afterAll(async () => {
  await t?.close()
})

interface Person {
  headers: Record<string, string>
  gone: boolean
}
interface Stay {
  id: string
  person: Person
}
type Balances = Map<string, number>
interface Step {
  name: string
  /** How often it is chosen, compared with the others. */
  weight: number
  /** Only these may change balances. */
  books?: true
  run: () => Promise<unknown>
}

/**
 * Plays one life. The same seed gives the same steps; only ids are new each time, and with them who gets
 * a leftover cent.
 */
async function live(seed: number) {
  // Numbers from fast-check, because Math.random cannot be repeated.
  const [numbers] = await fc.sample(fc.array(fc.nat(0x7fffffff), { minLength: 6000, maxLength: 6000 }), { seed, numRuns: 1 })
  let used = 0
  const below = (limit: number) => numbers![used++ % numbers!.length]! % limit
  const pick = <T>(list: T[]): T => list[below(list.length)]!
  const some = <T>(list: T[]): T[] => {
    const chosen = list.filter(() => below(2) === 0)
    return chosen.length > 0 ? chosen : [pick(list)]
  }

  let time = START
  t.setNow(new Date(time))
  const day = (offset = 0) => new Date(time + offset * DAY).toISOString().slice(0, 10)

  const log: string[] = []
  const done = new Map<string, number>()
  const send = async (person: Person, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await t.app.inject({ method, url: `/api/v1${url}`, headers: person.headers, ...(payload && { payload }) })
    log.push(`${method} ${url} ${JSON.stringify(payload ?? null)} -> ${res.statusCode}`)
    if (res.statusCode >= 500) throw new Error(`${res.statusCode} ${res.body}`)
    return { ok: res.statusCode < 300, body: res.body ? res.json() : undefined }
  }
  const newPerson = async (name: string): Promise<Person> => {
    const { headers } = await createUser(t.app, name)
    // Longer than any of these lives.
    await t.db.update(sessions).set({ expiresAt: new Date(START + 3650 * DAY) })
    return { headers, gone: false }
  }

  const founder = await newPerson('Person 0')
  const { body: created } = await send(founder, 'POST', '/households', { name: `WG ${seed}`, timezone: 'UTC' })
  const wg = `/households/${created.id}`
  const people = [founder]
  const stays: Stay[] = [{ id: created.me.id, person: founder }]
  // As if the first person had lived there for a while, so that late bookings are possible.
  await t.db.update(memberships).set({ joinedOn: '2026-12-01' }).where(eq(memberships.id, created.me.id))
  const templates: string[] = []

  const readBalances = (): Promise<Balances> =>
    t.db.transaction((tx) => inHousehold(tx, created.id, () => loadBalances(tx, created.id)))
  const state = async () => {
    const rows = await t.db.select().from(memberships).where(eq(memberships.householdId, created.id))
    // Without bookings, a household ends with its last person.
    if (rows.length === 0) return undefined
    const of = (id: string) => rows.find((row) => row.id === id)!
    const status = ({ id }: Stay) => (of(id).closedAt ? 'closed' : (of(id).leftOn ?? '9999') >= day() ? 'active' : 'movedOut')
    const active = stays.filter((stay) => status(stay) === 'active' && !stay.person.gone)
    const admins = active.filter(({ id }) => of(id).role === 'admin')
    const left = stays.filter((stay) => status(stay) === 'movedOut')
    return { of, active, admins, left }
  }

  /** With the people as they are now. Every step is allowed to be refused. */
  function possible({ of, active, admins, left }: NonNullable<Awaited<ReturnType<typeof state>>>, isLate: boolean): Step[] {
    // The last one may leave as well, but not before much has happened.
    const mayLeave = isLate || active.length > 1
    const [actor, admin] = [pick(active), pick(admins)]
    const amount = () => 1 + below(20_000)
    const splitAmong = (among: Stay[]) => {
      const chosen = some(among)
      return below(2) === 0
        ? { mode: 'equal', memberIds: chosen.map(({ id }) => id) }
        : { mode: 'weights', weights: chosen.map(({ id }) => ({ memberId: id, weight: 1 + below(4) })) }
    }
    const expense = (offset: number) => {
      const date = day(offset)
      const there = stays.filter(({ id }) => of(id).joinedOn <= date && date <= (of(id).leftOn ?? '9999') && !of(id).closedAt)
      const among = there.length > 0 ? there : active
      return { date, description: 'Einkauf', amount: amount(), payerId: pick(among).id, split: splitAmong(among) }
    }
    const entry = async () => {
      const { body } = await send(actor.person, 'GET', `${wg}/entries`)
      return body.entries.length > 0 ? pick<{ id: string; version: number; kind: string }>(body.entries) : undefined
    }
    const join = async (person: Person) => {
      const invite = await send(admin.person, 'POST', `${wg}/invites`)
      if (!invite.ok) return invite
      const joined = await send(person, 'POST', `/invites/${invite.body.code}/accept`)
      if (joined.ok) stays.push({ id: joined.body.me.id, person })
      return joined
    }
    const settlementOf = async (stay: Stay) =>
      (await send(admin.person, 'GET', `${wg}/members/${stay.id}/settlement`)).body as {
        balance: number
        transfers: { fromId: string; toId: string; amount: number }[]
      }

    const steps: Step[] = [
      {
        name: 'Ausgabe', weight: 6, books: true,
        run: () => send(actor.person, 'POST', `${wg}/expenses`, { id: randomUUID(), ...expense(0) }),
      },
      {
        name: 'nachgetragene Ausgabe', weight: 4, books: true,
        run: () => send(actor.person, 'POST', `${wg}/expenses`, { id: randomUUID(), ...expense(-below(30)) }),
      },
      {
        name: 'Zahlung', weight: 2, books: true,
        run: () => {
          const payment = { id: randomUUID(), payerId: pick(stays).id, toId: pick(stays).id, amount: amount() }
          return send(actor.person, 'POST', `${wg}/payments`, payment)
        },
      },
      {
        name: 'Änderung', weight: 3, books: true,
        run: async () => {
          const old = await entry()
          if (old?.kind !== 'expense') return
          return send(actor.person, 'PUT', `${wg}/entries/${old.id}`, { kind: 'expense', version: old.version, ...expense(-below(10)) })
        },
      },
      {
        name: 'Löschung', weight: 2, books: true,
        run: async () => {
          const old = await entry()
          return old && send(actor.person, 'DELETE', `${wg}/entries/${old.id}?version=${old.version}`)
        },
      },
      {
        name: 'wiederkehrende Ausgabe', weight: 1, books: true,
        run: async () => {
          const id = randomUUID()
          const { date: startOn, ...content } = expense(below(5))
          const split = below(2) === 0 ? { mode: 'equal', memberIds: 'all' } : content.split
          const rhythm = { unit: 'week', interval: 1 + below(3) }
          const made = await send(actor.person, 'POST', `${wg}/recurring`, { ...content, id, split, rhythm, startOn })
          if (made.ok) templates.push(id)
          return made
        },
      },
      {
        name: 'Fortsetzung', weight: 1, books: true,
        run: async () => {
          if (templates.length === 0) return
          const [id, payerId] = [pick(templates), actor.id]
          await send(actor.person, 'PATCH', `${wg}/recurring/${id}`, { payerId, split: { mode: 'equal', memberIds: 'all' } })
          return send(actor.person, 'POST', `${wg}/recurring/${id}/resume`, { skipMissed: below(2) === 0 })
        },
      },
      {
        name: 'Zeit vergeht', weight: 5,
        run: async () => {
          time += (1 + below(6)) * DAY
          t.setNow(new Date(time))
        },
      },
      { name: 'automatische Buchungen', weight: 3, books: true, run: () => bookDueExpenses(t) },
      {
        name: 'Einzug', weight: active.length < 3 ? 6 : 1,
        run: async () => {
          const person = await newPerson(`Person ${people.length}`)
          people.push(person)
          return join(person)
        },
      },
      {
        name: 'Rückkehr', weight: 2,
        run: async () => {
          const away = people.filter((person) => !person.gone && !active.some((stay) => stay.person === person))
          return away.length > 0 ? join(pick(away)) : undefined
        },
      },
      {
        name: 'Auszug', weight: mayLeave ? 3 : 0,
        run: () => {
          const target = pick(active)
          const by = below(2) === 0 ? admin : target
          return send(by.person, 'PUT', `${wg}/members/${target.id}/exit`, { leftOn: day(below(12) - 6) })
        },
      },
      {
        name: 'zurückgenommener Auszug', weight: 1,
        run: () => send(admin.person, 'DELETE', `${wg}/members/${pick(active).id}/exit`),
      },
      {
        name: 'Rolle', weight: 2,
        run: () => send(admin.person, 'PATCH', `${wg}/members/${pick(active).id}`, { role: below(3) > 0 ? 'admin' : 'member' }),
      },
      {
        name: 'gelöschtes Konto', weight: mayLeave ? 1 : 0,
        run: async () => {
          const person = pick(people.filter(({ gone }) => !gone))
          const deleted = await send(person, 'DELETE', '/me', { password: TEST_PASSWORD })
          person.gone = deleted.ok
          return deleted
        },
      },
    ]
    if (left.length > 0) {
      const target = pick(left)
      const others = active.filter(({ person }) => person !== target.person)
      const settle = async (route: 'write-off' | 'waive', by: Person, sign: 1 | -1) => {
        const open = sign * (await settlementOf(target)).balance
        if (open <= 0 || others.length === 0) return
        const amount = below(3) === 0 ? 1 + below(open) : open
        const split = splitAmong(others)
        return send(by, 'POST', `${wg}/members/${target.id}/${route}`, { id: randomUUID(), amount, split })
      }
      steps.push(
        {
          name: 'Ausgleich', weight: 3, books: true,
          run: async () => {
            const { transfers } = await settlementOf(target)
            for (const { fromId: payerId, toId, amount } of transfers) {
              await send(actor.person, 'POST', `${wg}/payments`, { id: randomUUID(), payerId, toId, amount })
            }
            // Whoever has paid what was suggested owes nothing any more.
            expect((await settlementOf(target)).balance).toBe(0)
            return { ok: true }
          },
        },
        { name: 'Abschreibung', weight: 2, books: true, run: () => settle('write-off', admin.person, -1) },
        ...(target.person.gone
          ? []
          : [{ name: 'Verzicht', weight: 2, books: true as const, run: () => settle('waive', target.person, 1) }]),
        // Books first what was still due.
        { name: 'Abschluss', weight: 3, books: true, run: () => send(admin.person, 'POST', `${wg}/members/${target.id}/close`) },
      )
    }
    return steps
  }

  let before = await readBalances()
  for (let i = 0; i < STEPS; i++) {
    const now = await state()
    // Nobody is left who could do anything.
    if (!now || now.active.length === 0 || now.admins.length === 0) break
    const steps = possible(now, i > STEPS * 0.8)
    let left = below(steps.reduce((sum, step) => sum + step.weight, 0))
    const step = steps.find(({ weight }) => (left -= weight) < 0)!
    log.push(`--- ${i}: ${step.name}`)
    try {
      const result = (await step.run()) as { ok?: boolean } | undefined
      if (result === undefined || typeof result !== 'object' || result.ok) done.set(step.name, (done.get(step.name) ?? 0) + 1)
      const after = await readBalances()
      expect([...after.values()].reduce((sum, balance) => sum + balance, 0)).toBe(0)
      if (!step.books) expect(after).toEqual(before)
      const closed = await t.db
        .select()
        .from(memberships)
        .where(and(eq(memberships.householdId, created.id), isNotNull(memberships.closedAt)))
      expect(closed.map(({ id }) => after.get(id) ?? 0)).toEqual(closed.map(() => 0))
      before = after
    } catch (cause) {
      const story = log.slice(-12).join('\n')
      throw new Error(`Seed ${seed}, step ${i} (${step.name}): ${(cause as Error).message}\n${story}`, { cause })
    }
  }
  expect(log.filter((line) => line.startsWith('---')).length).toBeGreaterThan(STEPS / 2)
  return done
}

const total = new Map<string, number>()

test.each(SEEDS)('zufälliges Leben einer WG, Seed %i: Summe 0, und kein Kommen und Gehen ändert einen Saldo', async (seed) => {
  for (const [name, count] of await live(seed)) total.set(name, (total.get(name) ?? 0) + count)
}, 30_000)

test('jede Art von Schritt ist darin mehrmals gelungen', () => {
  const rare = ALL_STEPS.filter((name) => (total.get(name) ?? 0) < 2)
  expect(rare, JSON.stringify([...total])).toEqual([])
})
