import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { asc, eq } from 'drizzle-orm'
import { emailOutbox, entries, throttles } from '../src/db/schema.js'
import { LOCKS } from '../src/db/locks.js'
import { enqueueMail, type Mail } from '../src/mail/outbox.js'
import { RUNNERS, startJobs, type Job, type Runner } from '../src/operations/jobs.js'
import { createHousehold, createTestApp } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const MINUTE = 60_000

let t: Awaited<ReturnType<typeof createTestApp>>

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})

const deps = (mailer = async (_mail: Mail) => {}) => ({ db: t.db, now: t.now, config: t.config, mailer })
const job = (run: Job['run'], everyMs = 0): Job => ({ name: 'Test', everyMs, run })

/** Starts the jobs and makes sure that they end with the test. */
const start = (jobs: Job[], tickMs = MINUTE) => startAll([{ lock: 1, tickMs, jobs }])

function startAll(runners?: Runner[], mailer?: (mail: Mail) => Promise<void>) {
  const stop = startJobs(deps(mailer), runners)
  onTestFinished(() => stop())
  return stop
}

function silenceErrors() {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => logged.mockRestore())
  return logged
}

/** A household with a monthly expense that is due from this day on. */
async function addTemplateFor(startOn: string) {
  const { householdId, members } = await createHousehold(t.app, ['Anna'])
  const payload = {
    id: randomUUID(),
    description: 'Miete',
    amount: 100,
    payerId: members.Anna.membershipId,
    split: { mode: 'equal', memberIds: 'all' },
    rhythm: { unit: 'month', interval: 1 },
    startOn,
  }
  const url = `/api/v1/households/${householdId}/recurring`
  const res = await t.app.inject({ method: 'POST', url, headers: members.Anna.headers, payload })
  expect(res.statusCode).toBe(201)
  return { bookings: () => t.db.$count(entries, eq(entries.householdId, householdId)) }
}

test('bucht Ausgaben, verschickt Mails und räumt Abgelaufenes auf', async () => {
  const wg = await addTemplateFor('2027-01-11')
  await t.db.transaction((tx) => enqueueMail(tx, { to: 'anna@example.com', subject: 'x', text: 'x', priority: 'account' }))
  await t.db.insert(throttles).values({ key: 'alt', attempts: [], expiresAt: START })

  t.setNow(new Date(START.getTime() + 24 * 60 * MINUTE))
  onTestFinished(() => t.setNow(START))
  startAll()
  await vi.waitFor(async () => {
    expect(await wg.bookings()).toBe(1)
    expect((await t.db.select().from(emailOutbox).orderBy(asc(emailOutbox.id)))[0]?.sentAt).not.toBeNull()
    expect(await t.db.$count(throttles)).toBe(0)
  })
})

test('während eine Zustellung hängt, wird weiter gebucht', async () => {
  onTestFinished(() => t.setNow(START))
  await t.db.delete(emailOutbox)
  const wg = await addTemplateFor('2027-01-11')
  let release = () => {}
  const delivered = new Promise<void>((resolve) => (release = resolve))
  onTestFinished(() => release())
  const mailer = vi.fn(() => delivered)
  await t.db.transaction((tx) => enqueueMail(tx, { to: 'anna@example.com', subject: 'x', text: 'x', priority: 'account' }))
  const stop = startAll(RUNNERS.map((runner) => ({ ...runner, tickMs: 5 })), mailer)
  await vi.waitFor(() => expect(mailer).toHaveBeenCalledOnce())
  expect(await wg.bookings()).toBe(0)
  // Only a later tick can book this.
  t.setNow(new Date(START.getTime() + 24 * 60 * MINUTE))
  await vi.waitFor(async () => expect(await wg.bookings()).toBe(1))
  expect((await t.db.select().from(emailOutbox))[0]?.sentAt).toBeNull()
  release()
  await stop()
})

test('Mails warten höchstens 5 Sekunden', () => {
  const mails = RUNNERS.find((runner) => runner.jobs.some((j) => j.name === 'sendPendingMails'))
  expect(mails).toMatchObject({ tickMs: 5000, jobs: [{ everyMs: 0 }] })
})

test.each(['removeOrphanedFiles', 'cleanUpInactive', 'deleteUnusedHouseholds', 'recountStorage', 'purgeRemovedItems'])('%s läuft täglich', (name) => {
  const all = RUNNERS.flatMap((runner) => runner.jobs)
  expect(all).toContainEqual(expect.objectContaining({ name, everyMs: 24 * 60 * MINUTE }))
})

test('jede Sperre hat ihre eigene Nummer', () => {
  expect(new Set(Object.values(LOCKS)).size).toBe(Object.keys(LOCKS).length)
})

test('Durchgänge überlappen nie, und ein Fehler hält die übrigen Aufgaben nicht auf', async () => {
  const logged = silenceErrors()
  let running = 0
  let most = 0
  let after = 0
  const slow = job(async () => {
    most = Math.max(most, ++running)
    await sleep(20)
    running--
  })
  const failing = job(async () => {
    throw new Error('kaputt')
  })
  start([slow, failing, job(async () => void after++)], 1)
  await vi.waitFor(() => expect(after).toBeGreaterThanOrEqual(3))
  expect(most).toBe(1)
  expect(logged.mock.calls.length).toBeGreaterThanOrEqual(3)
  expect(logged.mock.calls[0]?.join(' ')).toContain('kaputt')
})

test('das Beenden wartet auf den laufenden Durchgang und beginnt nichts Neues', async () => {
  const events: string[] = []
  const stop = start(
    [
      job(async (_deps, signal) => {
        events.push('Beginn')
        await sleep(50)
        events.push(signal.aborted ? 'Ende nach Signal' : 'Ende')
      }),
      job(async () => void events.push('zweite Aufgabe')),
    ],
    1,
  )
  await vi.waitFor(() => expect(events).toEqual(['Beginn']))
  await stop()
  expect(events).toEqual(['Beginn', 'Ende nach Signal'])
  await sleep(20)
  expect(events).toHaveLength(2)
})

test('das Beenden wartet nicht bis zum nächsten Durchgang', async () => {
  const run = vi.fn(async () => {})
  const stop = start([job(run)], 60 * MINUTE)
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
  await stop()
})

test('mehrere Server arbeiten nie gleichzeitig, ohne eine Transaktion offen zu halten', async () => {
  let running = 0
  let most = 0
  let runs = 0
  const openTransactions: unknown[] = []
  const exclusive = job(async () => {
    most = Math.max(most, ++running)
    await sleep(10)
    const { rows } = await t.db.$client.query(
      `select state from pg_stat_activity
       where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`,
    )
    openTransactions.push(...rows)
    running--
    runs++
  })
  for (let i = 0; i < 3; i++) start([exclusive], 1)
  await vi.waitFor(() => expect(runs).toBeGreaterThanOrEqual(5))
  expect(most).toBe(1)
  expect(openTransactions).toEqual([])
})

test('eine seltene Aufgabe läuft erst nach ihrer Frist wieder, nach einem Fehler aber sofort', async () => {
  silenceErrors()
  onTestFinished(() => t.setNow(START))
  let ticks = 0
  const daily = vi.fn(async () => {})
  daily.mockRejectedValueOnce(new Error('kaputt'))
  start([job(daily, 24 * 60 * MINUTE), job(async () => void ticks++)], 1)
  await vi.waitFor(() => expect(ticks).toBeGreaterThanOrEqual(5))
  expect(daily).toHaveBeenCalledTimes(2)
  t.setNow(new Date(START.getTime() + 24 * 60 * MINUTE))
  await vi.waitFor(() => expect(daily).toHaveBeenCalledTimes(3))
})

test('eine abgebrochene Datenbankverbindung beendet weder den Prozess noch den Takt', async () => {
  silenceErrors()
  let runs = 0
  start(
    [
      job(async () => {
        if (++runs > 1) return
        await t.db.$client.query(
          `select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory'
           and database = (select oid from pg_database where datname = current_database())`,
        )
        await sleep(20)
      }),
    ],
    1,
  )
  await vi.waitFor(() => expect(runs).toBeGreaterThanOrEqual(3))
})
