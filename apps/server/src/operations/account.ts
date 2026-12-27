import { finished } from 'node:stream'
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { AppDeps } from '../app.js'
import { verifyPassword } from '../auth/passwords.js'
import { requireUser } from '../auth/sessions.js'
import { forgetThrottlesOf } from '../auth/service.js'
import { resetThrottle, throttle } from '../auth/throttle.js'
import type { Tx } from '../db/client.js'
import { emailOutbox, emailTokens, households, memberships, sessions, users } from '../db/schema.js'
import { AppError } from '../errors.js'
import { setExit } from '../exits/service.js'
import { clearBrowserCache } from '../headers.js'
import { inHousehold, memberStatus, type Household } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { findMember } from '../households/members.js'
import { lockForWriting } from '../ledger/rules.js'
import { viaDisk } from '../receipts/store.js'
import { accountExport, writeExport } from './export.js'

const PASSWORD_ATTEMPTS = { max: 10, windowMs: 15 * 60_000 }
/** An export loads everything about a person. */
const EXPORTS = { max: 10, windowMs: 60 * 60_000 }

/** What people may do with their account as a whole; the rest is in auth/routes.ts. */
export const accountRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app
  /** Accounts whose export is being written or sent. */
  const exporting = new Set<string>()

  app.get('/me/export', { schema: { response: { 200: accountExport } } }, async (req, reply) => {
    const { id } = await requireUser(req)
    // Every export occupies disk space until it has arrived.
    if (exporting.has(id)) {
      reply.header('retry-after', 60)
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Ein Export läuft bereits. Bitte später erneut versuchen.')
    }
    exporting.add(id)
    finished(reply.raw, () => exporting.delete(id))
    await throttle(deps.db, `export:account:${id}`, EXPORTS, deps.now())
    const day = deps.now().toISOString().slice(0, 10)
    const { stream, bytes } = await viaDisk(deps, (write) => writeExport(deps, id, write))
    return reply
      .headers({
        'content-type': 'application/json; charset=utf-8',
        'content-length': bytes,
        'content-disposition': `attachment; filename="mitenand-export-${day}.json"`,
      })
      // Not one of the declared type, which is only for the documentation: it is already written out.
      .send(stream as never)
  })

  app.delete(
    '/me',
    {
      schema: {
        body: z.object({ password: z.string().min(1).max(200) }),
        response: { 204: z.undefined().describe('Konto gelöscht, aktive Mitgliedschaften enden heute') },
      },
    },
    async (req, reply) => {
      const { id } = await requireUser(req)
      await deleteAccount(deps, id, req.body.password)
      req.setSessionCookie(null)
      clearBrowserCache(reply)
      return reply.status(204).send()
    },
  )
}

const wrongPassword = () => new AppError(400, 'WRONG_PASSWORD', 'Das Passwort ist falsch.')

/**
 * Removes everything that says who the person was. The memberships stay without a name, because the
 * balances of the others depend on them. Either everything happens or nothing.
 */
async function deleteAccount(deps: AppDeps, userId: string, password: string): Promise<void> {
  const { db, now } = deps
  const attempts = `delete:account:${userId}`
  await throttle(db, attempts, PASSWORD_ATTEMPTS, now())
  const [found] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId))
  if (!found?.passwordHash || !(await verifyPassword(found.passwordHash, password))) throw wrongPassword()
  await resetThrottle(db, attempts)
  const { passwordHash } = found

  await db.transaction(async (tx) => {
    // The user first, then the households in a fixed order. From here on, the person can neither
    // sign in nor join another household.
    const [user] = await tx
      .select({ email: users.email })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.passwordHash, passwordHash)))
      .for('update')
    if (!user?.email) throw wrongPassword()
    const { email } = user

    const open = await tx
      .select({ membershipId: memberships.id, household: households })
      .from(memberships)
      .innerJoin(households, eq(households.id, memberships.householdId))
      .where(and(eq(memberships.userId, userId), isNull(memberships.closedAt)))
      .orderBy(asc(households.id))
    for (const { membershipId, household } of open) await moveOutToday(deps, tx, household, membershipId)

    await tx.delete(sessions).where(eq(sessions.userId, userId))
    await tx.delete(emailTokens).where(eq(emailTokens.userId, userId))
    await tx.delete(emailOutbox).where(and(eq(emailOutbox.to, email), isNull(emailOutbox.sentAt)))
    // Mails that went out still count for the daily limit.
    await tx.update(emailOutbox).set({ to: '', lastError: null }).where(eq(emailOutbox.to, email))
    await forgetThrottlesOf(tx, email)
    await tx
      .update(users)
      .set({ name: 'Ehemaliges Mitglied', email: null, passwordHash: null, emailVerifiedAt: null, deletedAt: now() })
      .where(eq(users.id, userId))
  })
}

/** Ends an active membership with the rules of any other exit; leaves earlier exits alone. */
async function moveOutToday({ config, now }: AppDeps, tx: Tx, { id, name }: Household, membershipId: string) {
  try {
    await inHousehold(tx, id, async () => {
      const { timezone } = await lockForWriting(tx, null, now())
      const me = await findMember(tx, membershipId)
      const today = todayIn(timezone, now())
      if (memberStatus(me, today) !== 'active' || me.leftOn === today) return
      await lockForWriting(tx, me.id, now())
      await setExit(tx, me, me.id, today, now(), config.LIMIT_MEMBERS)
    })
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    const { statusCode, code, message, details } = error
    throw new AppError(statusCode, code, `${message} (${name})`, undefined, { ...details, household: { id, name } })
  }
}
