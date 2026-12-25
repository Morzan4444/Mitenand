import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { inspect } from 'node:util'
import { asc } from 'drizzle-orm'
import { emailOutbox } from '../src/db/schema.js'
import { cleanUpOutbox, createMailer, enqueueMail, sendPendingMails, type Mail } from '../src/mail/outbox.js'
import { createTestApp } from './helpers.js'

const START = new Date('2027-01-10T12:00:00Z')
const MINUTE = 60_000

let t: Awaited<ReturnType<typeof createTestApp>>
let sent: Mail[]
let logged: ReturnType<typeof vi.spyOn>

beforeAll(async () => {
  t = await createTestApp({ now: START })
})
afterAll(async () => {
  await t?.close()
})
beforeEach(async () => {
  t.setNow(START)
  sent = []
  await t.db.delete(emailOutbox)
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  logged.mockRestore()
})

const deliver = async (mail: Mail) => {
  sent.push(mail)
}
const deps = (limit = 0, mailer = deliver) => ({
  db: t.db,
  now: t.now,
  config: { ...t.config, LIMIT_EMAILS_PER_DAY: limit },
  mailer,
})
const enqueue = (subject: string, priority: 'confirmed' | 'account' | 'notice' = 'account', expiresAt?: Date) =>
  t.db.transaction((tx) =>
    enqueueMail(tx, { to: 'anna@example.com', subject, text: `Text ${subject}`, priority, ...(expiresAt && { expiresAt }) }),
  )
const rows = () => t.db.select().from(emailOutbox).orderBy(asc(emailOutbox.id))
const subjects = () => sent.map((mail) => mail.subject)

test('verschickt in Reihenfolge und löscht danach den Text', async () => {
  await enqueue('eins')
  await enqueue('zwei')
  expect(await sendPendingMails(deps())).toBe(2)
  expect(sent).toEqual([
    { to: 'anna@example.com', subject: 'eins', text: 'Text eins' },
    { to: 'anna@example.com', subject: 'zwei', text: 'Text zwei' },
  ])
  expect((await rows()).map((r) => [r.sentAt, r.text])).toEqual([[START, null], [START, null]])
  expect(await sendPendingMails(deps())).toBe(0)
})

test('eine zurückgerollte Änderung hinterlässt keine Mail', async () => {
  await expect(
    t.db.transaction(async (tx) => {
      await enqueueMail(tx, { to: 'anna@example.com', subject: 'x', text: 'x', priority: 'account' })
      throw new Error('abgebrochen')
    }),
  ).rejects.toThrow('abgebrochen')
  expect(await rows()).toEqual([])
})

test('Tageslimit 1: zuerst die account-Mail, die notice-Mail bleibt bis zum nächsten UTC-Tag liegen', async () => {
  await enqueue('Hinweis', 'notice')
  await enqueue('Konto', 'account')
  expect(await sendPendingMails(deps(1))).toBe(1)
  expect(subjects()).toEqual(['Konto'])

  t.setNow(new Date('2027-01-10T23:59:59.999Z'))
  expect(await sendPendingMails(deps(1))).toBe(0)
  t.setNow(new Date('2027-01-11T00:00:00Z'))
  expect(await sendPendingMails(deps(1))).toBe(1)
  expect(subjects()).toEqual(['Konto', 'Hinweis'])
})

test('Hinweise belegen höchstens die Hälfte des Tageslimits, Konto-Mails den Rest', async () => {
  for (let i = 0; i < 4; i++) await enqueue(`Hinweis ${i}`, 'notice')
  expect(await sendPendingMails(deps(4))).toBe(2)
  for (let i = 0; i < 3; i++) await enqueue(`Konto ${i}`)
  expect(await sendPendingMails(deps(4))).toBe(2)
  expect(subjects()).toEqual(['Hinweis 0', 'Hinweis 1', 'Konto 0', 'Konto 1'])
  expect(await sendPendingMails(deps(0))).toBe(3)
})

test('ein Fünftel des Tageslimits bleibt für bestätigte Konten, und ihre Mails gehen zuerst', async () => {
  for (let i = 0; i < 9; i++) await enqueue(`Neu ${i}`)
  expect(await sendPendingMails(deps(10))).toBe(8)
  for (let i = 0; i < 3; i++) await enqueue(`Reset ${i}`, 'confirmed')
  expect(await sendPendingMails(deps(10))).toBe(2)
  expect(subjects().slice(8)).toEqual(['Reset 0', 'Reset 1'])
  t.setNow(new Date('2027-01-11T00:00:00Z'))
  await sendPendingMails(deps(10))
  expect(subjects().slice(10)).toEqual(['Reset 2', 'Neu 8'])
})

test('ist der Link abgelaufen, verschwindet der Text, auch wenn heute nichts mehr verschickt wird', async () => {
  await enqueue('heute', 'account')
  expect(await sendPendingMails(deps(1))).toBe(1)
  await enqueue('Link', 'account', new Date(START.getTime() + MINUTE))
  await sendPendingMails(deps(1))
  expect((await rows())[1]?.text).toBe('Text Link')
  t.setNow(new Date(START.getTime() + MINUTE))
  await sendPendingMails(deps(1))
  expect((await rows())[1]).toMatchObject({ text: null, sentAt: null })
  t.setNow(new Date(START.getTime() + 31 * 24 * 60 * MINUTE))
  await cleanUpOutbox(t)
  expect(await rows()).toEqual([])
})

test('eine Mail, die gerade unterwegs ist, verliert ihren Text nicht', async () => {
  await enqueue('Link', 'account', new Date(START.getTime() + MINUTE))
  await t.db.update(emailOutbox).set({ lockedUntil: new Date(START.getTime() + 5 * MINUTE) })
  t.setNow(new Date(START.getTime() + 2 * MINUTE))
  await sendPendingMails(deps())
  expect((await rows())[0]?.text).toBe('Text Link')
})

test('parallele Läufe verschicken nichts doppelt und halten das Limit ein', async () => {
  for (let i = 0; i < 8; i++) await enqueue(`Mail ${i}`, 'confirmed')
  const slow = async (mail: Mail) => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    sent.push(mail)
  }
  const counts = await Promise.all([1, 2, 3, 4].map(() => sendPendingMails(deps(5, slow))))
  expect(counts.reduce((a, b) => a + b)).toBe(5)
  expect(new Set(subjects()).size).toBe(5)
  expect(sent).toHaveLength(5)
})

test('ein Fehler wird vermerkt, hält andere Mails nicht auf und wird später wiederholt', async () => {
  await enqueue('kaputt')
  await enqueue('gut')
  const failing = async (mail: Mail) => {
    if (mail.subject === 'kaputt') throw Object.assign(new Error('nope'), { code: 'ECONNECTION' })
    await deliver(mail)
  }
  expect(await sendPendingMails(deps(0, failing))).toBe(1)
  expect(subjects()).toEqual(['gut'])
  expect((await rows())[0]).toMatchObject({ attempts: 1, lastError: 'nope', sentAt: null, text: 'Text kaputt' })
  expect(logged).toHaveBeenCalledOnce()
  expect(inspect(logged.mock.calls)).toContain('ECONNECTION')
  expect(inspect(logged.mock.calls)).not.toMatch(/Text|anna@/)

  expect(await sendPendingMails(deps())).toBe(0)
  t.setNow(new Date(START.getTime() + MINUTE))
  expect(await sendPendingMails(deps())).toBe(1)
  expect(subjects()).toEqual(['gut', 'kaputt'])
})

test('nach 8 Fehlversuchen wird aufgegeben und der Text gelöscht; Fehler zählen nicht zum Limit', async () => {
  await enqueue('kaputt')
  const failing = vi.fn().mockRejectedValue(new Error('nope'))
  for (let i = 0; i < 12; i++) {
    t.setNow(new Date(START.getTime() + i * 7 * 60 * MINUTE))
    await sendPendingMails(deps(1, failing))
  }
  expect(failing).toHaveBeenCalledTimes(8)
  expect((await rows())[0]).toMatchObject({ attempts: 8, sentAt: null, text: null })
})

test('eine beim Absturz angefangene Mail wird nach Ablauf der Reservierung erneut verschickt', async () => {
  await enqueue('unterbrochen')
  await t.db.update(emailOutbox).set({ attempts: 1, lockedUntil: new Date(START.getTime() + 5 * MINUTE) })
  expect(await sendPendingMails(deps())).toBe(0)
  t.setNow(new Date(START.getTime() + 5 * MINUTE))
  expect(await sendPendingMails(deps())).toBe(1)
})

test('ein Abbruchsignal beendet den Lauf nach der aktuellen Mail', async () => {
  await enqueue('eins')
  await enqueue('zwei')
  const stop = new AbortController()
  const mailer = async (mail: Mail) => {
    await deliver(mail)
    stop.abort()
  }
  expect(await sendPendingMails(deps(0, mailer), stop.signal)).toBe(1)
  expect(subjects()).toEqual(['eins'])
})

test('ohne SMTP_URL erscheint die Mail im Log, in Produktion nie', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  onTestFinished(() => info.mockRestore())
  const mail = { to: 'anna@example.com', subject: 'Betreff', text: 'http://localhost:3000/verify#token=x' }
  await createMailer(t.config)(mail)
  expect(info.mock.calls.flat().join()).toContain(mail.text)
  expect(() => createMailer({ ...t.config, NODE_ENV: 'production' })).toThrow(/SMTP_URL/)
})

test('mit SMTP_URL geht die Mail mit MAIL_FROM an den Mailserver', async () => {
  let received = ''
  const server = createServer((socket) => {
    socket.write('220 test\r\n')
    let inBody = false
    socket.on('data', (chunk) => {
      received += chunk
      if (inBody) {
        if (!received.endsWith('\r\n.\r\n')) return
        inBody = false
        socket.write('250 ok\r\n')
      } else if (/^DATA/i.test(chunk.toString())) {
        inBody = true
        socket.write('354 go\r\n')
      } else if (/^QUIT/i.test(chunk.toString())) {
        socket.end('221 bye\r\n')
      } else {
        socket.write('250 ok\r\n')
      }
    })
  }).listen(0, '127.0.0.1')
  onTestFinished(() => void server.close())
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo

  const mailer = createMailer({ ...t.config, SMTP_URL: `smtp://127.0.0.1:${port}`, MAIL_FROM: 'Mitenand <wg@example.com>' })
  await mailer({ to: 'anna@example.com', subject: 'Betreff', text: 'Inhalt der Mail' })
  expect(received).toContain('MAIL FROM:<wg@example.com>')
  expect(received).toContain('RCPT TO:<anna@example.com>')
  expect(received).toContain('Subject: Betreff')
  expect(received).toContain('Inhalt der Mail')
})
