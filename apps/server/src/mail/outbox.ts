import { and, count, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { createTransport } from 'nodemailer'
import type { AppDeps } from '../app.js'
import type { Config } from '../config.js'
import type { Db, Tx } from '../db/client.js'
import { LOCKS } from '../db/locks.js'
import { emailOutbox, inactivityWarnings } from '../db/schema.js'
import { MINUTE } from '../units.js'

const KEPT = 30 * 24 * 60 * MINUTE
/** Must be longer than one delivery can take. */
const RESERVATION = 5 * MINUTE
/** With the delays below, a mail server may be down for most of a day. */
const MAX_ATTEMPTS = 8
/** Part of the daily limit that notices may use, so that there are always mails left for accounts. */
const NOTICE_SHARE = 0.5
/** Part of it that is kept for people who have confirmed their address, above all to reset a password. */
const CONFIRMED_SHARE = 0.2
const retryDelay = (attempts: number) => Math.min(5 ** (attempts - 1), 6 * 60) * MINUTE

export interface Mail {
  to: string
  subject: string
  text: string
}

/** In the order of sending. */
const PRIORITIES = ['confirmed', 'account', 'notice'] as const
type Priority = (typeof PRIORITIES)[number]

export type Mailer = (mail: Mail) => Promise<void>

export type MailDeps = Pick<AppDeps, 'config' | 'db' | 'now'> & { mailer: Mailer }

export function createMailer(config: Config): Mailer {
  if (config.SMTP_URL) {
    const transport = createTransport({
      url: config.SMTP_URL,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    })
    return async (mail) => {
      await transport.sendMail({ from: config.MAIL_FROM, ...mail })
    }
  }
  if (config.NODE_ENV === 'production') throw new Error('SMTP_URL is required in production')
  return async ({ to, subject, text }) => console.info(`Mail to ${to}: ${subject}\n\n${text}`)
}

/** Call it in the transaction of the change that causes the mail. */
export async function enqueueMail(
  tx: Tx,
  /** With `expiresAt`, the mail is worthless from then on and no longer sent. */
  mail: Mail & { priority: Priority; expiresAt?: Date; inactivityWarningId?: string },
): Promise<void> {
  await tx.insert(emailOutbox).values(mail)
}

/** Whether the mails that would go out before a new one already make up a whole day. */
export async function isQueueFull(db: Db | Tx, config: Config, priority: Priority): Promise<boolean> {
  const limit = config.LIMIT_EMAILS_PER_DAY
  if (limit === 0) return false
  const before = PRIORITIES.slice(0, PRIORITIES.indexOf(priority) + 1)
  return (await db.$count(emailOutbox, and(isWaiting, inArray(emailOutbox.priority, before)))) >= limit
}

/**
 * Sends what is due, within the daily limit, and returns how many mails went out. May run in
 * parallel. If the process dies between delivery and bookkeeping, that one mail is sent twice.
 */
export async function sendPendingMails(deps: MailDeps, signal?: AbortSignal): Promise<number> {
  const { db, now, mailer } = deps
  await dropExpired(deps)
  let sent = 0
  while (!signal?.aborted) {
    const next = await reserveNext(deps)
    if (!next) break
    const { id, attempts, to, subject, text, inactivityWarningId } = next
    const thisMail = eq(emailOutbox.id, id)
    try {
      await mailer({ to, subject, text })
    } catch (error) {
      const { message, code } = error as Error & { code?: string }
      console.error(`Mail ${id} failed, attempt ${attempts} of ${MAX_ATTEMPTS}: ${code ?? 'unknown error'}`)
      await db
        .update(emailOutbox)
        .set({
          lockedUntil: null,
          lastError: String(message).slice(0, 500),
          nextAttemptAt: new Date(now().getTime() + retryDelay(attempts)),
          ...(attempts >= MAX_ATTEMPTS && { text: null }),
        })
        .where(thisMail)
      continue
    }
    await db.transaction(async (tx) => {
      await tx.update(emailOutbox).set({ sentAt: now(), lockedUntil: null, text: null }).where(thisMail)
      if (!inactivityWarningId) return
      const thisWarning = eq(inactivityWarnings.id, inactivityWarningId)
      await tx.update(inactivityWarnings).set({ deliveredAt: now() }).where(thisWarning)
    })
    sent++
  }
  return sent
}

/** Mails that went out since midnight UTC or are on their way. */
export async function countMailsToday(db: Db | Tx, now: Date): Promise<{ total: number; notices: number }> {
  const startOfDay = new Date(now)
  startOfDay.setUTCHours(0, 0, 0, 0)
  const [today] = await db
    .select({ total: count(), notices: count(sql`case when ${emailOutbox.priority} = 'notice' then 1 end`) })
    .from(emailOutbox)
    .where(
      or(gte(emailOutbox.sentAt, startOfDay), and(isNull(emailOutbox.sentAt), gt(emailOutbox.lockedUntil, now))),
    )
  return today!
}

/** Mails that are still to be sent, now or later. */
export const countWaitingMails = (db: Db): Promise<number> => db.$count(emailOutbox, isWaiting)

const isWaiting = and(isNull(emailOutbox.sentAt), isNotNull(emailOutbox.text))

/** Links must not stay readable any longer than they work, also not in a backup. */
async function dropExpired({ db, now }: Pick<AppDeps, 'db' | 'now'>): Promise<void> {
  const { expiresAt, lockedUntil } = emailOutbox
  const isIdle = or(isNull(lockedUntil), lte(lockedUntil, now()))
  await db.update(emailOutbox).set({ text: null }).where(and(isWaiting, lte(expiresAt, now()), isIdle))
}

/** Forgets the text of mails that were given up during a crash, and after 30 days who received what. */
export async function cleanUpOutbox({ db, now }: Pick<AppDeps, 'db' | 'now'>): Promise<void> {
  const time = now()
  const { sentAt, createdAt, attempts, lockedUntil } = emailOutbox
  const givenUp = and(
    isNull(sentAt),
    gte(attempts, MAX_ATTEMPTS),
    or(isNull(lockedUntil), lte(lockedUntil, time)),
  )
  await db.update(emailOutbox).set({ text: null }).where(and(givenUp, isNotNull(emailOutbox.text)))
  const old = new Date(time.getTime() - KEPT)
  await db.delete(emailOutbox).where(or(lte(sentAt, old), and(isNull(sentAt), isNull(emailOutbox.text), lte(createdAt, old))))
}

/** Reserves the next mail, so that nobody holds a transaction open during the delivery. */
async function reserveNext({ config, db, now }: MailDeps) {
  const time = now()
  return db.transaction(async (tx) => {
    // One at a time: otherwise parallel runs could each take the last mail of the day.
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCKS.outbox})`)

    const limit = config.LIMIT_EMAILS_PER_DAY
    const allowed: Priority[] = [...PRIORITIES]
    if (limit > 0) {
      const today = await countMailsToday(tx, time)
      if (today.total >= limit) return null
      if (today.notices >= Math.ceil(limit * NOTICE_SHARE)) allowed.pop()
      if (today.total >= limit - Math.floor(limit * CONFIRMED_SHARE)) allowed.splice(1)
    }

    const due = tx
      .select({ id: emailOutbox.id })
      .from(emailOutbox)
      .where(
        and(
          isNull(emailOutbox.sentAt),
          isNotNull(emailOutbox.text),
          inArray(emailOutbox.priority, allowed),
          lt(emailOutbox.attempts, MAX_ATTEMPTS),
          or(isNull(emailOutbox.lockedUntil), lte(emailOutbox.lockedUntil, time)),
          or(isNull(emailOutbox.nextAttemptAt), lte(emailOutbox.nextAttemptAt, time)),
        ),
      )
      .orderBy(sql`array_position(array['confirmed', 'account', 'notice'], ${emailOutbox.priority})`, emailOutbox.id)
      .limit(1)
    const [mail] = await tx
      .update(emailOutbox)
      .set({
        attempts: sql`${emailOutbox.attempts} + 1`,
        lockedUntil: new Date(time.getTime() + RESERVATION),
      })
      .where(inArray(emailOutbox.id, due))
      .returning()
    return mail?.text == null ? null : { ...mail, text: mail.text }
  })
}
