import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { createTransport } from 'nodemailer'
import type { AppDeps } from '../app.js'
import type { Config } from '../config.js'
import type { Tx } from '../db/client.js'
import { emailOutbox } from '../db/schema.js'

const MINUTE = 60_000
// Arbitrary, but must stay the same across releases.
const OUTBOX_LOCK = 7_305_002
/** Must be longer than one delivery can take. */
const RESERVATION = 5 * MINUTE
/** With the delays below, a mail server may be down for most of a day. */
const MAX_ATTEMPTS = 8
const retryDelay = (attempts: number) => Math.min(5 ** (attempts - 1), 6 * 60) * MINUTE

export interface Mail {
  to: string
  subject: string
  text: string
}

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
export async function enqueueMail(tx: Tx, mail: Mail & { priority: 'account' | 'notice' }): Promise<void> {
  await tx.insert(emailOutbox).values(mail)
}

/**
 * Sends what is due, within the daily limit, and returns how many mails went out. May run in
 * parallel. If the process dies between delivery and bookkeeping, that one mail is sent twice.
 */
export async function sendPendingMails(deps: MailDeps, signal?: AbortSignal): Promise<number> {
  const { db, now, mailer } = deps
  let sent = 0
  while (!signal?.aborted) {
    const next = await reserveNext(deps)
    if (!next) break
    const { id, attempts, to, subject, text } = next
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
    await db.update(emailOutbox).set({ sentAt: now(), lockedUntil: null, text: null }).where(thisMail)
    sent++
  }
  return sent
}

/** Reserves the next mail, so that nobody holds a transaction open during the delivery. */
async function reserveNext({ config, db, now }: MailDeps) {
  const time = now()
  return db.transaction(async (tx) => {
    // One at a time: otherwise parallel runs could each take the last mail of the day.
    await tx.execute(sql`select pg_advisory_xact_lock(${OUTBOX_LOCK})`)

    if (config.LIMIT_EMAILS_PER_DAY > 0) {
      const startOfDay = new Date(time)
      startOfDay.setUTCHours(0, 0, 0, 0)
      const [today] = await tx
        .select({ mails: count() })
        .from(emailOutbox)
        .where(
          or(
            gte(emailOutbox.sentAt, startOfDay),
            and(isNull(emailOutbox.sentAt), gt(emailOutbox.lockedUntil, time)),
          ),
        )
      if ((today?.mails ?? 0) >= config.LIMIT_EMAILS_PER_DAY) return null
    }

    const due = tx
      .select({ id: emailOutbox.id })
      .from(emailOutbox)
      .where(
        and(
          isNull(emailOutbox.sentAt),
          isNotNull(emailOutbox.text),
          lt(emailOutbox.attempts, MAX_ATTEMPTS),
          or(isNull(emailOutbox.lockedUntil), lte(emailOutbox.lockedUntil, time)),
          or(isNull(emailOutbox.nextAttemptAt), lte(emailOutbox.nextAttemptAt, time)),
        ),
      )
      .orderBy(desc(sql`${emailOutbox.priority} = 'account'`), emailOutbox.id)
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
