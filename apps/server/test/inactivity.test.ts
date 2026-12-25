import { randomUUID } from 'node:crypto'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { asc, eq, isNull, sql } from 'drizzle-orm'
import {
  emailOutbox,
  entries,
  households,
  inactivityWarnings,
  jobRuns,
  memberships,
  sessions,
  users,
} from '../src/db/schema.js'
import { sendPendingMails, type Mail } from '../src/mail/outbox.js'
import { cleanUpInactive } from '../src/operations/inactivity.js'
import { bookDueExpenses } from '../src/recurring/service.js'
import { createHousehold, createTestApp, createUser, TEST_PASSWORD, whileLocked } from './helpers.js'

const at = (day: string) => new Date(`${day}T12:00:00Z`)
const START = at('2027-01-10')
// 10, 11 and 11.5 months after the start, and the day of the deletion.
const [FIRST, SECOND, THIRD, END] = ['2027-11-10', '2027-12-10', '2027-12-25', '2028-01-10'] as const

let t: Awaited<ReturnType<typeof createTestApp>>
let sent: Mail[]

beforeAll(async () => {
  t = await createTestApp({ now: START, env: { LIMIT_EMAILS_PER_DAY: 0 } })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(async () => {
  t.setNow(START)
  sent = []
  await t.db.delete(households)
  await t.db.delete(emailOutbox)
  await t.db.delete(jobRuns)
})

const deliver = async (mail: Mail) => void sent.push(mail)

/** As if the server had been up all the time until this day. */
async function upUntil(day: string) {
  const ranAt = new Date(at(day).getTime() - 24 * 3_600_000)
  await t.db.insert(jobRuns).values({ name: 'cleanUpInactive', ranAt }).onConflictDoUpdate({
    target: jobRuns.name,
    set: { ranAt },
  })
  t.setNow(at(day))
}

/** What the server does on that day. Returns the subjects of the new mails. */
async function run(day: string, mailer = deliver) {
  await upUntil(day)
  return runNow(mailer)
}

/** The same without pretending that it was up before. */
async function runNow(mailer = deliver) {
  await cleanUpInactive(t)
  const before = sent.length
  await sendPendingMails({ ...t, mailer })
  return sent.slice(before).map((mail) => mail.subject)
}

async function setUp<const Name extends string>(names: Name[]) {
  const wg = await createHousehold(t.app, names)
  await t.db.update(sessions).set({ expiresAt: at('2035-01-01') })
  const ofHousehold = eq(households.id, wg.householdId)
  return {
    ...wg,
    async emailOf(name: Name) {
      const [user] = await t.db.select().from(users).where(eq(users.id, wg.members[name].userId))
      return user!.email!
    },
    exists: async () => (await t.db.$count(households, ofHousehold)) === 1,
    lastActivity: async () => (await t.db.select().from(households).where(ofHousehold))[0]?.lastActivityAt,
    get: (path: string, name: Name) =>
      t.app.inject({ url: `/api/v1/households/${wg.householdId}${path}`, headers: wg.members[name].headers }),
    async deleteAccount(name: Name) {
      const payload = { password: TEST_PASSWORD }
      const { headers } = wg.members[name]
      const res = await t.app.inject({ method: 'DELETE', url: '/api/v1/me', headers, payload })
      expect(res.statusCode).toBe(204)
    },
    leave: (name: Name, leftOn: string) =>
      t.db.update(memberships).set({ leftOn }).where(eq(memberships.id, wg.members[name].membershipId)),
  }
}

function silenceErrors() {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => logged.mockRestore())
  return logged
}

describe('Aktivität', () => {
  test('Öffnen der WG zählt, mit höchstens einem Schreibvorgang pro Tag', async () => {
    const wg = await setUp(['Anna'])
    t.setNow(new Date(START.getTime() + 23 * 3_600_000))
    expect((await wg.get('', 'Anna')).statusCode).toBe(200)
    expect(await wg.lastActivity()).toEqual(START)
    t.setNow(at('2027-01-11'))
    await Promise.all([wg.get('/members', 'Anna'), wg.get('/balances', 'Anna')])
    expect(await wg.lastActivity()).toEqual(at('2027-01-11'))
  })

  test('Fremde, die Liste der WGs und automatische Buchungen zählen nicht', async () => {
    const wg = await setUp(['Anna'])
    const { headers, membershipId } = wg.members.Anna
    const payload = {
      id: randomUUID(),
      description: 'Miete',
      amount: 100,
      payerId: membershipId,
      split: { mode: 'equal', memberIds: 'all' },
      rhythm: { unit: 'month', interval: 1 },
      startOn: '2027-01-20',
    }
    const url = `/api/v1/households/${wg.householdId}`
    expect((await t.app.inject({ method: 'POST', url: `${url}/recurring`, headers, payload })).statusCode).toBe(201)
    t.setNow(at('2027-02-10'))
    expect(await bookDueExpenses(t)).toBe(1)
    const stranger = await createUser(t.app, 'Fremde')
    expect((await t.app.inject({ url, headers: stranger.headers })).statusCode).toBe(404)
    await t.app.inject({ url: '/api/v1/households', headers })
    expect(await wg.lastActivity()).toEqual(START)
  })
})

describe('Inaktive WG', () => {
  test('Warnungen nach 10, 11 und 11,5 Monaten, Löschung samt Fotos nach 12', async () => {
    const wg = await setUp(['Anna', 'Ben'])
    const other = await setUp(['Caro'])
    const files = join(t.config.UPLOAD_DIR, wg.householdId)
    await mkdir(files, { recursive: true })
    await writeFile(join(files, `${randomUUID()}.webp`), 'x')

    expect(await run('2027-11-09')).toEqual([])
    for (const day of [FIRST, SECOND, THIRD]) {
      await t.db.update(households).set({ lastActivityAt: at(day) }).where(eq(households.id, other.householdId))
      expect(await run(day)).toHaveLength(2)
      expect(await run(day)).toEqual([])
    }
    expect(new Set(sent.map((mail) => mail.to))).toEqual(new Set([await wg.emailOf('Anna'), await wg.emailOf('Ben')]))
    expect(sent[0]?.text).toContain('10.01.2028')
    expect(sent[0]?.text).toContain('WG Test')
    expect(sent[0]?.text).not.toContain('offene Salden')

    expect(await run('2028-01-09')).toEqual([])
    expect(await wg.exists()).toBe(true)
    await run(END)
    expect([await wg.exists(), await other.exists()]).toEqual([false, true])
    await expect(access(files)).rejects.toThrow()
    // The accounts stay.
    expect((await t.app.inject({ url: '/api/v1/me', headers: wg.members.Anna.headers })).statusCode).toBe(200)
  })

  test('mit offenen Salden steht das in der Mail, gelöscht wird trotzdem', async () => {
    const wg = await setUp(['Anna', 'Ben'])
    const split = { mode: 'equal', memberIds: [wg.members.Ben.membershipId] }
    const payload = { id: randomUUID(), description: 'x', amount: 5, payerId: wg.members.Anna.membershipId, split }
    const url = `/api/v1/households/${wg.householdId}/expenses`
    expect((await t.app.inject({ method: 'POST', url, headers: wg.members.Anna.headers, payload })).statusCode).toBe(201)
    for (const day of [FIRST, SECOND, THIRD]) await run(day)
    expect(sent.map((mail) => mail.text.includes('offene Salden'))).toEqual(Array(6).fill(true))
    await run(END)
    expect(await wg.exists()).toBe(false)
    expect(await t.db.$count(entries)).toBe(0)
  })

  test('Aktivität setzt alles zurück und zieht wartende Warnungen zurück', async () => {
    const wg = await setUp(['Anna'])
    await run(FIRST)
    await run(SECOND)
    t.setNow(at(THIRD))
    await cleanUpInactive(t)
    expect(await t.db.$count(emailOutbox, isNull(emailOutbox.sentAt))).toBe(1)
    t.setNow(new Date(at(THIRD).getTime() + 1000))
    await wg.get('', 'Anna')
    expect(await run('2027-12-26')).toEqual([])
    expect(await t.db.$count(inactivityWarnings)).toBe(0)
    await run(END)
    expect(await wg.exists()).toBe(true)
    expect(await run('2028-10-25')).toEqual([])
    expect(await run('2028-10-26')).toHaveLength(1)
  })

  test('wartet schon ein ganzer Tag an Mails, kommt keine Warnung dazu; sie folgt später', async () => {
    const wg = await setUp(['Anna'])
    t.config.LIMIT_EMAILS_PER_DAY = 2
    onTestFinished(() => void (t.config.LIMIT_EMAILS_PER_DAY = 0))
    const mail = { to: 'x@example.com', subject: 'x', text: 'x', priority: 'notice' as const }
    await t.db.insert(emailOutbox).values([mail, mail])
    t.setNow(at(FIRST))
    await cleanUpInactive(t)
    const toAnna = eq(emailOutbox.to, await wg.emailOf('Anna'))
    expect(await t.db.$count(emailOutbox, toAnna)).toBe(0)
    await t.db.delete(emailOutbox)
    await cleanUpInactive(t)
    expect(await t.db.$count(emailOutbox, toAnna)).toBe(1)
    expect(await wg.exists()).toBe(true)
  })

  test('nach langem Ausfall des Servers kommt zuerst eine Warnung, dann 14 Tage Frist ab dem Versand', async () => {
    const wg = await setUp(['Anna'])
    await run(FIRST)
    expect(await run('2028-06-01')).toHaveLength(1)
    expect(sent.at(-1)?.text).toContain('15.06.2028')
    await run('2028-06-14')
    expect(await wg.exists()).toBe(true)
    await run('2028-06-15')
    expect(await wg.exists()).toBe(false)
  })

  test('nur eine wirklich verschickte Warnung zählt; nach Fehlschlägen folgt eine neue', async () => {
    silenceErrors()
    const wg = await setUp(['Anna'])
    const broken = async () => {
      throw new Error('kaputt')
    }
    // Eight attempts, then the mail is given up.
    for (let day = 25; day <= 31; day++) await run(`2027-12-${day}`, broken)
    await run('2028-01-01', broken)
    await run(END, broken)
    await run('2028-02-01', broken)
    expect(await wg.exists()).toBe(true)
    expect(await run('2028-02-10')).toHaveLength(1)
    await run('2028-02-23')
    expect(await wg.exists()).toBe(true)
    await run('2028-02-24')
    expect(await wg.exists()).toBe(false)
  })

  test('sind alle ausgezogen, gehen die Warnungen an die letzten Admins', async () => {
    const wg = await setUp(['Anna', 'Ben', 'Caro', 'Dora'])
    for (const name of ['Ben', 'Caro'] as const) {
      const mine = eq(memberships.id, wg.members[name].membershipId)
      await t.db.update(memberships).set({ role: 'admin' }).where(mine)
    }
    await wg.leave('Anna', '2027-01-20')
    for (const name of ['Ben', 'Caro', 'Dora'] as const) await wg.leave(name, '2027-02-01')
    await run(FIRST)
    expect(sent.map((mail) => mail.to).sort()).toEqual([await wg.emailOf('Ben'), await wg.emailOf('Caro')].sort())
    // Looking at the own settlement also counts.
    await wg.get(`/members/${wg.members.Dora.membershipId}/settlement`, 'Dora')
    expect(await wg.lastActivity()).toEqual(at(FIRST))
  })

  test('haben die letzten Admins kein Konto mehr, gehen die Warnungen an die übrigen Ausgezogenen', async () => {
    const wg = await setUp(['Anna', 'Ben', 'Caro', 'Dora'])
    // An admin who left earlier is one of the others.
    await t.db.update(memberships).set({ role: 'admin' }).where(eq(memberships.id, wg.members.Dora.membershipId))
    await wg.leave('Dora', '2027-01-20')
    for (const name of ['Anna', 'Ben', 'Caro'] as const) await wg.leave(name, '2027-02-01')
    t.setNow(at('2027-02-02'))
    await wg.deleteAccount('Anna')
    await wg.deleteAccount('Caro')
    const others = [await wg.emailOf('Ben'), await wg.emailOf('Dora')].sort()
    await run(FIRST)
    expect(sent.map((mail) => mail.to).sort()).toEqual(others)

    // The last warning is late, so its 14 days end after the twelve months.
    expect(await run('2028-01-05')).toHaveLength(2)
    await run('2028-01-18')
    expect(await wg.exists()).toBe(true)
    await run('2028-01-19')
    expect(await wg.exists()).toBe(false)
  })

  test('hat niemand mehr ein Konto, wird nach 12 Monaten ohne Warnung samt Fotos gelöscht', async () => {
    const wg = await setUp(['Anna', 'Ben'])
    for (const name of ['Anna', 'Ben'] as const) await wg.leave(name, '2027-02-01')
    t.setNow(at('2027-02-02'))
    for (const name of ['Anna', 'Ben'] as const) await wg.deleteAccount(name)
    const files = join(t.config.UPLOAD_DIR, wg.householdId)
    await mkdir(files, { recursive: true })
    await writeFile(join(files, `${randomUUID()}.webp`), 'x')
    for (const day of [FIRST, SECOND, THIRD, '2028-01-09']) await run(day)
    expect(await wg.exists()).toBe(true)
    await run(END)
    expect(await wg.exists()).toBe(false)
    expect(sent).toEqual([])
    await expect(access(files)).rejects.toThrow()
  })

  test('mit einem einzigen verbliebenen Konto wird nie ohne zugestellte Warnung gelöscht', async () => {
    silenceErrors()
    const wg = await setUp(['Anna', 'Ben'])
    for (const name of ['Anna', 'Ben'] as const) await wg.leave(name, '2027-02-01')
    t.setNow(at('2027-02-02'))
    await wg.deleteAccount('Anna')
    const broken = async () => {
      throw new Error('kaputt')
    }
    for (const day of [FIRST, SECOND, THIRD, END, '2028-03-01']) await run(day, broken)
    expect(await wg.exists()).toBe(true)
  })

  test('nur an aktive Mitglieder mit bestätigter Adresse', async () => {
    const wg = await setUp(['Anna', 'Ben', 'Caro'])
    await wg.leave('Ben', '2027-02-01')
    await t.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, wg.members.Caro.userId))
    await run(FIRST)
    expect(sent.map((mail) => mail.to)).toEqual([await wg.emailOf('Anna')])
  })

  test('ist niemand erreichbar, wird nichts gelöscht', async () => {
    const wg = await setUp(['Anna'])
    await t.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, wg.members.Anna.userId))
    for (const day of [FIRST, SECOND, THIRD, END, '2028-06-01']) await run(day)
    expect(await wg.exists()).toBe(true)
  })

  test.each(['Anna', 'Ben'] as const)('der Link in der Mail öffnet genau diese WG: %s', async (name) => {
    const wg = await setUp(['Anna', 'Ben'])
    if (name === 'Ben') for (const each of ['Anna', 'Ben'] as const) await wg.leave(each, '2027-02-01')
    if (name === 'Ben') await t.db.update(memberships).set({ role: 'admin' })
    for (const day of [FIRST, SECOND, THIRD]) await run(day)
    const mail = sent.findLast((one) => one.text.includes('/h/'))
    expect(mail?.text).toContain(`${t.config.PUBLIC_URL}/h/${wg.householdId}\n`)

    // What the page loads there. For people who moved out, the answer is 403, but it still counts.
    t.setNow(at('2028-01-09'))
    await t.app.inject({ url: '/api/v1/households', headers: wg.members[name].headers })
    expect(await wg.lastActivity()).toEqual(START)
    expect((await wg.get('/members', name)).statusCode).toBe(name === 'Anna' ? 200 : 403)
    await run(END)
    expect(await wg.exists()).toBe(true)
    expect(await t.db.$count(inactivityWarnings)).toBe(0)
  })

  test('wer abgeschlossen hat, erfährt nur vom Export', async () => {
    const wg = await setUp(['Anna', 'Ben'])
    for (const name of ['Anna', 'Ben'] as const) await wg.leave(name, '2027-02-01')
    await t.db.update(memberships).set({ role: 'admin' })
    await t.db.update(memberships).set({ closedAt: START }).where(eq(memberships.id, wg.members.Ben.membershipId))
    await run(FIRST)
    const [annas, bens] = [await wg.emailOf('Anna'), await wg.emailOf('Ben')]
    const textTo = (to: string) => sent.find((mail) => mail.to === to)?.text
    expect(textTo(annas)).toContain('/h/')
    expect(textTo(bens)).toContain(`${t.config.PUBLIC_URL}/account\n`)
    expect(textTo(bens)).not.toContain('/h/')
    expect(textTo(bens)).not.toMatch(/öffnet sie/i)
  })

  describe('wer die Warnung erhielt, löscht das Konto', () => {
    test('die andere Person wird neu gewarnt und hat wieder 14 Tage', async () => {
      const wg = await setUp(['Anna', 'Ben'])
      for (const name of ['Anna', 'Ben'] as const) await wg.leave(name, '2027-02-01')
      for (const day of [FIRST, SECOND, THIRD]) await run(day)
      expect(new Set(sent.map((mail) => mail.to))).toEqual(new Set([await wg.emailOf('Anna')]))
      t.setNow(at('2028-01-09'))
      await wg.deleteAccount('Anna')
      expect(await wg.lastActivity()).toEqual(START)

      expect(await run(END)).toHaveLength(1)
      expect(sent.at(-1)).toMatchObject({ to: await wg.emailOf('Ben'), text: expect.stringContaining('24.01.2028') })
      await run('2028-01-23')
      expect(await wg.exists()).toBe(true)
      await run('2028-01-24')
      expect(await wg.exists()).toBe(false)
    })

    test('bleibt jemand übrig, der sie auch erhielt, braucht es keine neue', async () => {
      const wg = await setUp(['Anna', 'Ben'])
      await t.db.update(memberships).set({ role: 'admin' })
      for (const name of ['Anna', 'Ben'] as const) await wg.leave(name, '2027-02-01')
      for (const day of [FIRST, SECOND, THIRD]) await run(day)
      t.setNow(at('2028-01-09'))
      await wg.deleteAccount('Anna')
      expect(await run(END)).toEqual([])
      expect(await wg.exists()).toBe(false)
    })
  })

  describe('mit offenem Saldo', () => {
    /** Caro paid 500.00 for Anna and moved out; Ben also lives there and has nothing to do with it. */
    async function setUpCredit() {
      const wg = await setUp(['Anna', 'Ben', 'Caro'])
      const split = { mode: 'equal', memberIds: [wg.members.Anna.membershipId] }
      const payload = { id: randomUUID(), description: 'Kaution', amount: 50_000, payerId: wg.members.Caro.membershipId, split }
      const url = `/api/v1/households/${wg.householdId}/expenses`
      const res = await t.app.inject({ method: 'POST', url, headers: wg.members.Caro.headers, payload })
      expect(res.statusCode).toBe(201)
      await wg.leave('Caro', '2027-02-01')
      const caro = await wg.emailOf('Caro')
      const toCaro = () => sent.filter((mail) => mail.to === caro)
      /** Delivers to everybody but these. */
      const except = (...addresses: string[]) => async (mail: Mail) => {
        if (addresses.includes(mail.to)) throw new Error('kaputt')
        return deliver(mail)
      }
      return { ...wg, caro, toCaro, except }
    }
    /** Every day from the one to the other, like the server. */
    async function runDaily(from: string, to: string, mailer = deliver) {
      for (let time = at(from).getTime(); time <= at(to).getTime(); time += 24 * 3_600_000) {
        await run(new Date(time).toISOString().slice(0, 10), mailer)
      }
    }

    test('wird auch gewarnt, wer ausgezogen ist, mit dem Betrag und dem Weg zum Export', async () => {
      const wg = await setUpCredit()
      for (const day of [FIRST, SECOND, THIRD]) expect(await run(day)).toHaveLength(3)
      expect(wg.toCaro()).toHaveLength(3)
      expect(wg.toCaro()[0]!.text).toContain('Du bekommst noch CHF 500.00')
      expect(wg.toCaro()[0]!.text).toContain(`${t.config.PUBLIC_URL}/account\n`)
      const textTo = async (name: 'Anna' | 'Ben') => {
        const email = await wg.emailOf(name)
        return sent.find((mail) => mail.to === email)!.text
      }
      expect(await textTo('Anna')).toContain('Du schuldest noch CHF 500.00')
      expect(await textTo('Ben')).toContain('offene Salden')
      expect(await textTo('Ben')).not.toContain('500.00')
      await run(END)
      expect(await wg.exists()).toBe(false)
    })

    test('hat jede dieser Personen ihre eigenen 14 Tage; die anderen erhalten keine zweite Warnung', async () => {
      silenceErrors()
      const wg = await setUpCredit()
      await runDaily(THIRD, '2028-01-11', wg.except(wg.caro))
      expect(sent).toHaveLength(2)
      expect(await wg.exists()).toBe(true)
      await runDaily('2028-01-12', '2028-01-20')
      expect(wg.toCaro()).toHaveLength(1)
      expect(sent).toHaveLength(3)
      const [warning] = await t.db.select().from(inactivityWarnings).where(eq(inactivityWarnings.userId, wg.members.Caro.userId))
      const end = new Date(warning!.deliveredAt!.getTime() + 14 * 24 * 3_600_000).toISOString().slice(0, 10)
      const dayBefore = new Date(at(end).getTime() - 24 * 3_600_000).toISOString().slice(0, 10)
      await run(dayBefore)
      expect(await wg.exists()).toBe(true)
      await run(end)
      expect(await wg.exists()).toBe(false)
    })

    test('hält eine nie erreichbare Adresse die Löschung 60 Tage auf, nicht für immer', async () => {
      silenceErrors()
      const wg = await setUpCredit()
      await runDaily(THIRD, '2028-02-22', wg.except(wg.caro))
      expect(await wg.exists()).toBe(true)
      // The last attempts may still be running on the 60th day.
      await runDaily('2028-02-23', '2028-03-08', wg.except(wg.caro))
      expect(await wg.exists()).toBe(false)
      expect(sent).toHaveLength(2)
    })

    test('wird nichts gelöscht, solange niemand eine Warnung erhalten hat', async () => {
      silenceErrors()
      const wg = await setUpCredit()
      const nobody = async () => {
        throw new Error('kaputt')
      }
      await runDaily(THIRD, '2028-03-20', nobody)
      expect(await wg.exists()).toBe(true)
    })

    test('reicht eine Warnung nur an die Person mit Saldo nicht, solange die anderen noch erreichbar sein könnten', async () => {
      silenceErrors()
      const wg = await setUpCredit()
      await runDaily(THIRD, '2028-01-20', wg.except(await wg.emailOf('Anna'), await wg.emailOf('Ben')))
      expect(wg.toCaro()).toHaveLength(1)
      expect(await wg.exists()).toBe(true)
    })

    test.each([
      ['ohne Konto', async (wg: Awaited<ReturnType<typeof setUpCredit>>) => wg.deleteAccount('Caro')],
      [
        'ohne bestätigte Adresse',
        async (wg: Awaited<ReturnType<typeof setUpCredit>>) => {
          await t.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, wg.members.Caro.userId))
        },
      ],
    ])('wird auf eine Person %s nicht gewartet', async (_, change) => {
      const wg = await setUpCredit()
      t.setNow(at('2027-02-02'))
      await change(wg)
      await t.db.update(households).set({ lastActivityAt: START }).where(eq(households.id, wg.householdId))
      for (const day of [FIRST, SECOND, THIRD]) await run(day)
      expect(wg.toCaro()).toEqual([])
      await run(END)
      expect(await wg.exists()).toBe(false)
    })

    test('bekommt eine eigene Warnung, wessen Saldo erst nach der letzten Warnung entstand', async () => {
      const wg = await setUpCredit()
      for (const day of [FIRST, SECOND, THIRD]) await run(day)
      // Like an automatic booking, which is no activity.
      await wg.leave('Ben', '2027-12-26')
      await t.db.update(entries).set({ payerId: wg.members.Ben.membershipId }).where(eq(entries.householdId, wg.householdId))
      await t.db.delete(inactivityWarnings).where(eq(inactivityWarnings.userId, wg.members.Ben.userId))
      expect(await run(END)).toHaveLength(1)
      expect(sent.at(-1)).toMatchObject({ to: await wg.emailOf('Ben'), text: expect.stringContaining('24.01.2028') })
      expect(await wg.exists()).toBe(true)
      await run('2028-01-24')
      expect(await wg.exists()).toBe(false)
    })
  })

  describe('der Server stand still', () => {
    test('mehr als 3 Tage: die letzte Warnung wird erneuert', async () => {
      const wg = await setUp(['Anna'])
      for (const day of [FIRST, SECOND, THIRD]) await run(day)
      t.setNow(at(END))
      expect(await runNow()).toHaveLength(1)
      expect(await wg.exists()).toBe(true)
      expect(sent.at(-1)?.text).toContain('24.01.2028')
      expect(await run('2028-01-23')).toEqual([])
      expect(await wg.exists()).toBe(true)
      await run('2028-01-24')
      expect(await wg.exists()).toBe(false)
    })

    test('bis zu 3 Tage ändern nichts', async () => {
      const wg = await setUp(['Anna'])
      for (const day of [FIRST, SECOND, THIRD, '2028-01-07']) await run(day)
      t.setNow(at(END))
      expect(await runNow()).toEqual([])
      expect(await wg.exists()).toBe(false)
    })

    test('eine wartende Mail mit altem Datum wird ersetzt', async () => {
      const wg = await setUp(['Anna'])
      await upUntil(THIRD)
      await cleanUpInactive(t)
      t.setNow(at('2028-02-01'))
      expect(await runNow()).toHaveLength(1)
      expect(sent[0]?.text).toContain('15.02.2028')
      expect(await wg.exists()).toBe(true)
    })
  })

  test('Aktivität im letzten Moment verhindert die Löschung', async () => {
    const wg = await setUp(['Anna'])
    for (const day of [FIRST, SECOND, THIRD]) await run(day)
    await upUntil(END)
    await whileLocked(t.db, wg.householdId, [() => cleanUpInactive(t)], (tx) =>
      tx.update(households).set({ lastActivityAt: at(END) }).where(eq(households.id, wg.householdId)),
    )
    expect(await wg.exists()).toBe(true)
  })

  test('wartet auf ein Konto, das gerade gelöscht wird, ohne die WG zu sperren', async () => {
    const wg = await setUp(['Anna', 'Ben'])
    for (const name of ['Anna', 'Ben'] as const) await wg.leave(name, '2027-02-01')
    await upUntil(FIRST)
    // In the order of DELETE /me: the user first, then the household.
    const running = await t.db.transaction(async (tx) => {
      const anna = eq(users.id, wg.members.Anna.userId)
      await tx.select().from(users).where(anna).for('update')
      const cleanUp = cleanUpInactive(t)
      await vi.waitFor(async () => {
        const waiting = sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
        expect((await t.db.execute(waiting)).rows).toHaveLength(1)
      }, 10_000)
      await tx.select().from(households).where(eq(households.id, wg.householdId)).for('update', { noWait: true })
      const gone = { email: null, passwordHash: null, emailVerifiedAt: null, deletedAt: t.now() }
      await tx.update(users).set(gone).where(anna)
      return { cleanUp }
    })
    await running.cleanUp
    const mails = await t.db.select().from(emailOutbox)
    expect(mails.map((mail) => mail.to)).toEqual([await wg.emailOf('Ben')])
  })

  test('parallele Läufe warnen einmal, und ein Fehler in einer WG hält die anderen nicht auf', async () => {
    const [wg, other] = [await setUp(['Anna']), await setUp(['Ben'])]
    t.setNow(at(FIRST))
    await Promise.all([cleanUpInactive(t), cleanUpInactive(t), cleanUpInactive(t)])
    const mails = await t.db.select().from(emailOutbox).orderBy(asc(emailOutbox.id))
    expect(mails.map((mail) => [mail.to, mail.priority]).sort()).toEqual(
      [[await wg.emailOf('Anna'), 'notice'], [await other.emailOf('Ben'), 'notice']].sort(),
    )

    const logged = silenceErrors()
    await t.db.update(households).set({ timezone: 'Kaputt/Zone' }).where(eq(households.id, wg.householdId))
    t.setNow(at(SECOND))
    await cleanUpInactive(t)
    const mailsTo = (email: string) => t.db.$count(emailOutbox, eq(emailOutbox.to, email))
    expect([await mailsTo(await wg.emailOf('Anna')), await mailsTo(await other.emailOf('Ben'))]).toEqual([1, 2])
    expect(logged).toHaveBeenCalledOnce()
  })

  test('ein Abbruchsignal beendet den Lauf', async () => {
    await setUp(['Anna'])
    t.setNow(at(FIRST))
    await cleanUpInactive(t, AbortSignal.abort())
    expect(await t.db.$count(emailOutbox)).toBe(0)
  })
})
