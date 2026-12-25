import { setTimeout as sleep } from 'node:timers/promises'
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, notExists, notInArray, or } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import type { Config } from '../config.js'
import type { Db, Tx } from '../db/client.js'
import { emailTokens, invites, memberships, operatorWarnings, sessions, throttles, users } from '../db/schema.js'
import { AppError } from '../errors.js'
import { isValidInvite } from '../households/service.js'
import { cleanUpOutbox, enqueueMail, isQueueFull } from '../mail/outbox.js'
import { alreadyRegisteredMail, resetMail, verificationMail } from './mails.js'
import { hashPassword, verifyPassword } from './passwords.js'
import { createSession, publicUser, unauthenticated, type User } from './sessions.js'
import {
  countAttempt,
  forgetAttempt,
  ipKey,
  networksOf,
  resetThrottle,
  resetThrottles,
  throttle,
  tooManyAttempts,
} from './throttle.js'
import { createToken, hashToken } from './tokens.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** For each network, so that nobody can lock somebody else out by trying wrong passwords. */
const LOGINS_PER_ACCOUNT_AND_NETWORK = { max: 10, windowMs: 15 * MINUTE }
/** Against guesses from many networks. */
const LOGINS_PER_ACCOUNT = { max: 100, windowMs: 15 * MINUTE }
const LOGINS_PER_IP = { max: 50, windowMs: 15 * MINUTE }
/** High enough for neighbours not to lock each other out, and too low to reach LOGINS_PER_ACCOUNT alone. */
const LOGINS_SITE_SHARE = 4
const VERIFICATIONS_PER_TOKEN = { max: 10, windowMs: 15 * MINUTE }
const VERIFICATIONS_PER_IP = { max: 50, windowMs: 15 * MINUTE }
/** To one address, for each network, so that nobody can use up what its owner needs, and over all of them. */
const REGISTRATIONS_PER_ADDRESS = { max: 5, total: 10, windowMs: HOUR }
/** Resets come before all other mails, so a few accounts must not use up the mails of everybody. */
const RESETS_PER_ADDRESS = { max: 5, total: 10, windowMs: DAY }
const MAILS_PER_IP = { max: 20, windowMs: HOUR }
const MAILS_SITE_SHARE = 2
/** So that a small daily limit does not lock out a whole household. */
const MIN_MAILS_PER_IP = 5
/** What one IP address may use of the daily limit for all mails. */
const IP_SHARE = 0.2
/** What all registrations together may use of it, however many addresses they come from. */
const REGISTRATION_SHARE = 0.5

const TOKEN_LIFETIME = { verify: 24 * HOUR, reset: HOUR }

const UNCONFIRMED_KEPT = 7 * DAY
const INVITES_KEPT = 30 * DAY
const OPERATOR_WARNINGS_KEPT = 30 * DAY

/** Longer than the work takes for a known address, so that the duration does not reveal one. */
const MIN_DURATION = 150

// Each followed by the network, or by "all".
const accountKey = (email: string) => `login:account:${email}:`
const mailKey = (email: string) => `mail:address:${email}:`
const resetKey = (email: string) => `mail:reset:${email}:`

/** The counters contain the address of an account that is about to be deleted. */
export async function forgetThrottlesOf(tx: Tx, email: string): Promise<void> {
  for (const keyOf of [accountKey, mailKey, resetKey]) await resetThrottles(tx, keyOf(email))
}

/** Stands in for a name that somebody else may have chosen. */
const NEUTRAL_NAME = 'Ohne Namen'

interface Registration {
  email: string
  name: string
  password: string
  inviteCode?: string | undefined
}

export async function register(deps: AppDeps, input: Registration, ip: string): Promise<void> {
  const { config, db, now } = deps
  // The address of the client first, so that nobody can try out invite codes without limit.
  await throttleMailsOfIp(deps, ip)
  await assertMayRegister(deps, input.inviteCode)
  if (!(await countMailTo(db, mailKey(input.email), ip, REGISTRATIONS_PER_ADDRESS, now()))) throw tooManyAttempts()
  await throttleRegistrations(deps)
  await withMinDuration(async () => {
    const { email, name } = input
    const passwordHash = await hashPassword(input.password)
    await db.transaction(async (tx) => {
      // The update changes nothing, but locks an existing account.
      const [user] = await tx
        .insert(users)
        .values({ email, name, passwordHash, createdAt: now() })
        .onConflictDoUpdate({ target: users.email, set: { email } })
        .returning({ id: users.id, emailVerifiedAt: users.emailVerifiedAt })
      if (!user) throw new Error('user was not created')
      if (user.emailVerifiedAt) {
        // Anybody can cause this one, so it has no precedence. It is as outdated as a link after a day.
        const expiresAt = new Date(now().getTime() + TOKEN_LIFETIME.verify)
        await enqueueMail(tx, { to: email, ...alreadyRegisteredMail(config), priority: 'account', expiresAt })
        return
      }
      await tx.update(users).set({ name, passwordHash }).where(eq(users.id, user.id))
      // The link carries the data of this registration: if somebody else registers the same address,
      // the owner still activates what they entered themselves.
      const { token, expiresAt } = await createEmailToken(tx, user.id, 'verify', now(), { name, passwordHash })
      const mail = verificationMail(config, token, input.inviteCode)
      await enqueueMail(tx, { to: email, ...mail, priority: 'account', expiresAt })
    })
  })
}

/** With registration closed, a valid invite still lets people in; they accept it once they are verified. */
async function assertMayRegister(deps: AppDeps, inviteCode: string | undefined): Promise<void> {
  if (deps.config.REGISTRATION_ENABLED) return
  if (inviteCode && (await isValidInvite(deps, inviteCode))) return
  throw new AppError(403, 'REGISTRATION_DISABLED', 'Die Registrierung ist geschlossen.')
}

/**
 * Confirms the address and signs the person in. The link proves access to the mailbox, the password
 * that it comes from the same person's registration and not from a stranger's.
 */
export async function verifyEmail(
  { db, now }: AppDeps,
  { token, password }: { token: string; password: string },
  ip: string,
): Promise<{ user: User; session: string }> {
  await throttle(db, `verify:ip:${ipKey(ip)}`, VERIFICATIONS_PER_IP, now())
  const [candidate] = await db.select().from(emailTokens).where(validToken(token, 'verify', now()))
  if (!candidate) throw invalidToken()
  await throttle(db, `verify:token:${candidate.tokenHash}`, VERIFICATIONS_PER_TOKEN, now())
  // Hashing is slow, so it happens before the transaction. The hash of a token never changes.
  if (!(await verifyPassword(candidate.passwordHash ?? undefined, password))) {
    throw new AppError(400, 'WRONG_PASSWORD', 'Das Passwort stimmt nicht mit deiner Registrierung überein.')
  }

  return db.transaction(async (tx) => {
    const { userId, name, passwordHash } = await consumeToken(tx, token, 'verify', now())
    if (name === null || passwordHash === null) throw new Error('verification token without registration')
    const [user] = await tx
      .update(users)
      .set({ name, passwordHash, emailVerifiedAt: now() })
      .where(eq(users.id, userId))
      .returning(publicUser)
    if (!user) throw new Error('user vanished while locked')
    return { user, session: await createSession(tx, userId, now()) }
  })
}

export async function login(
  { db, now }: AppDeps,
  { email, password }: { email: string; password: string },
  ip: string,
): Promise<{ user: User; session: string }> {
  // The address first: a blocked client must not use up the attempts of an account.
  const networks = networksOf(ip, LOGINS_SITE_SHARE)
  const throttleNetworks = async (prefix: string, { max, windowMs }: typeof LOGINS_PER_IP) => {
    for (const { key, share } of networks) await throttle(db, prefix + key, { max: max * share, windowMs }, now())
  }
  await throttleNetworks('login:ip:', LOGINS_PER_IP)
  await throttleNetworks(accountKey(email), LOGINS_PER_ACCOUNT_AND_NETWORK)
  const ofAll = `${accountKey(email)}all`
  await throttle(db, ofAll, LOGINS_PER_ACCOUNT, now())

  const [found] = await db.select().from(users).where(eq(users.email, email))
  const matches = await verifyPassword(found?.passwordHash ?? undefined, password)
  // An unconfirmed address gets the same answer: otherwise registering it and then signing in
  // would reveal whether it already had an account.
  if (!matches || !found?.passwordHash || !found.emailVerifiedAt) throw invalidCredentials()
  const { passwordHash } = found

  return db.transaction(async (tx) => {
    // A password reset in the meantime ended all sessions; the old password must not open a new one.
    const [user] = await tx
      .select(publicUser)
      .from(users)
      .where(and(eq(users.id, found.id), eq(users.passwordHash, passwordHash)))
      .for('share')
    if (!user) throw invalidCredentials()
    for (const { key } of networks) await resetThrottle(tx, accountKey(email) + key)
    // Only this attempt: whoever is guessing elsewhere must not start again from zero.
    await forgetAttempt(tx, ofAll)
    return { user, session: await createSession(tx, user.id, now()) }
  })
}

const invalidCredentials = () =>
  new AppError(
    401,
    'INVALID_CREDENTIALS',
    'E-Mail-Adresse oder Passwort ist falsch, oder die Adresse ist noch nicht bestätigt. Neue Konten müssen zuerst über den Link in der E-Mail bestätigt werden.',
  )

export async function requestReset(deps: AppDeps, email: string, ip: string): Promise<void> {
  const { config, db, now } = deps
  await throttleMailsOfIp(deps, ip)
  await withMinDuration(async () => {
    await db.transaction(async (tx) => {
      // Locked, so that the account cannot be deleted before the token refers to it.
      const [user] = await tx
        .select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt })
        .from(users)
        .where(eq(users.email, email))
        .for('key share')
      if (!user) return
      const priority = user.emailVerifiedAt ? 'confirmed' : 'account'
      // It would not go out today, and by tomorrow the link has expired.
      if (await isQueueFull(tx, config, priority)) return
      // Without an error, which would reveal the account. The links that were already sent keep working.
      if (!(await countMailTo(tx, resetKey(email), ip, RESETS_PER_ADDRESS, now()))) return
      if (!user.emailVerifiedAt && !(await countUnconfirmed(tx, config, now()))) return
      const { token, expiresAt } = await createEmailToken(tx, user.id, 'reset', now())
      await enqueueMail(tx, { to: email, ...resetMail(config, token), priority, expiresAt })
    })
  })
}

/** Sets a new password and ends all sessions. The link also proves that the address is right. */
export async function resetPassword(
  { db, now }: AppDeps,
  { token, password }: { token: string; password: string },
): Promise<void> {
  const [candidate] = await db.select().from(emailTokens).where(validToken(token, 'reset', now()))
  if (!candidate) throw invalidToken()
  // Hashing is slow, so it happens before the transaction, which then checks the token again.
  const passwordHash = await hashPassword(password)
  await db.transaction(async (tx) => {
    const { userId, email, emailVerifiedAt } = await consumeToken(tx, token, 'reset', now())
    // Until the address is confirmed, anybody may have registered it and chosen the name.
    const confirmed = emailVerifiedAt ? {} : { emailVerifiedAt: now(), name: NEUTRAL_NAME }
    await tx.update(users).set({ passwordHash, ...confirmed }).where(eq(users.id, userId))
    await tx.delete(sessions).where(eq(sessions.userId, userId))
    await resetThrottles(tx, accountKey(email))
  })
}

export async function renameUser({ db }: AppDeps, userId: string, name: string): Promise<User> {
  // The account may have been deleted since the request began, and must not get a name again.
  const existing = and(eq(users.id, userId), isNull(users.deletedAt))
  const [user] = await db.update(users).set({ name }).where(existing).returning(publicUser)
  if (!user) throw unauthenticated()
  return user
}

/** Removes what has expired anyway; without it the tables would only grow. */
export async function deleteExpired(deps: Pick<AppDeps, 'db' | 'now'>): Promise<void> {
  const { db, now } = deps
  for (const table of [sessions, emailTokens, throttles]) {
    await db.delete(table).where(lte(table.expiresAt, now()))
  }
  const oldInvites = new Date(now().getTime() - INVITES_KEPT)
  await db.delete(invites).where(or(lte(invites.expiresAt, oldInvites), lte(invites.revokedAt, oldInvites)))
  await deleteUnconfirmed(deps)
  // What is left of deleted accounts is only needed as long as a household refers to it.
  const ofUser = db.select({ id: memberships.id }).from(memberships).where(eq(memberships.userId, users.id))
  await db.delete(users).where(and(isNotNull(users.deletedAt), notExists(ofUser)))
  const oldDay = new Date(now().getTime() - OPERATOR_WARNINGS_KEPT).toISOString().slice(0, 10)
  await db.delete(operatorWarnings).where(lt(operatorWarnings.day, oldDay))
  await cleanUpOutbox(deps)
}

/** Accounts whose address nobody confirmed, unless a link to do so is still open. */
async function deleteUnconfirmed({ db, now }: Pick<AppDeps, 'db' | 'now'>): Promise<void> {
  const createdBefore = new Date(now().getTime() - UNCONFIRMED_KEPT)
  await db.transaction(async (tx) => {
    const old = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(isNull(users.emailVerifiedAt), isNull(users.deletedAt), lte(users.createdAt, createdBefore)))
      .for('update', { skipLocked: true })
    if (old.length === 0) return
    // Asked under the lock: a link created in the meantime is visible now, and none can follow.
    const open = tx.select({ userId: emailTokens.userId }).from(emailTokens).where(gt(emailTokens.expiresAt, now()))
    await tx.delete(users).where(and(inArray(users.id, old.map((user) => user.id)), notInArray(users.id, open)))
  })
}

async function throttleMailsOfIp({ config, db, now }: AppDeps, ip: string): Promise<void> {
  const limit = config.LIMIT_EMAILS_PER_DAY
  for (const { key, share } of networksOf(ip, MAILS_SITE_SHARE)) {
    await throttle(db, `mail:ip:${key}`, { ...MAILS_PER_IP, max: MAILS_PER_IP.max * share }, now())
    if (limit === 0) continue
    const max = Math.max(MIN_MAILS_PER_IP, Math.floor(limit * IP_SHARE)) * share
    await throttle(db, `mail:ip-day:${key}`, { max, windowMs: DAY }, now())
  }
}

/** Counts a mail to an address, or returns false if this network or all together have asked for enough of them. */
async function countMailTo(
  db: Db | Tx,
  prefix: string,
  ip: string,
  { max, total, windowMs }: typeof RESETS_PER_ADDRESS,
  now: Date,
): Promise<boolean> {
  // Not more for a /48: it could use up the total alone.
  for (const { key } of networksOf(ip, 1)) {
    if (!(await countAttempt(db, prefix + key, { max, windowMs }, now))) return false
  }
  return countAttempt(db, `${prefix}all`, { max: total, windowMs }, now)
}

/** Asked before looking for an account, so that the answer says nothing about it. */
async function throttleRegistrations({ config, db, now }: AppDeps): Promise<void> {
  if (await countUnconfirmed(db, config, now())) return
  const message = 'Heute sind keine weiteren Registrierungen möglich. Bitte morgen erneut versuchen.'
  throw new AppError(429, 'REGISTRATIONS_PAUSED', message)
}

/** Counts a mail to somebody without a confirmed account, or returns false if these have used up their share. */
async function countUnconfirmed(db: Db | Tx, config: Config, now: Date): Promise<boolean> {
  const limit = config.LIMIT_EMAILS_PER_DAY
  if (limit === 0) return true
  if (await isQueueFull(db, config, 'account')) return false
  const max = Math.ceil(limit * REGISTRATION_SHARE)
  return countAttempt(db, 'mail:registrations', { max, windowMs: DAY }, now)
}

async function withMinDuration(work: () => Promise<void>): Promise<void> {
  await Promise.all([work(), sleep(MIN_DURATION)])
}

async function createEmailToken(
  tx: Tx,
  userId: string,
  purpose: 'verify' | 'reset',
  now: Date,
  registration?: { name: string; passwordHash: string },
): Promise<{ token: string; expiresAt: Date }> {
  const token = createToken()
  const expiresAt = new Date(now.getTime() + TOKEN_LIFETIME[purpose])
  await tx.insert(emailTokens).values({ tokenHash: hashToken(token), userId, purpose, expiresAt, ...registration })
  return { token, expiresAt }
}

const validToken = (token: string, purpose: 'verify' | 'reset', now: Date) =>
  and(
    eq(emailTokens.tokenHash, hashToken(token)),
    eq(emailTokens.purpose, purpose),
    gt(emailTokens.expiresAt, now),
  )

/** Uses up the token and with it every other open link of the person. Leaves the user row locked. */
async function consumeToken(tx: Tx, token: string, purpose: 'verify' | 'reset', now: Date) {
  const valid = validToken(token, purpose, now)
  const [candidate] = await tx.select({ userId: emailTokens.userId }).from(emailTokens).where(valid)
  if (!candidate) throw invalidToken()
  // Everybody locks the user first; only then is the token still being there conclusive.
  const user = await lockUser(tx, eq(users.id, candidate.userId))
  const [used] = await tx.select().from(emailTokens).where(valid)
  if (!used) throw invalidToken()
  await tx.delete(emailTokens).where(eq(emailTokens.userId, user.id))
  return { ...used, email: user.email, emailVerifiedAt: user.emailVerifiedAt }
}

const invalidToken = () => new AppError(400, 'INVALID_TOKEN', 'Der Link ist ungültig oder abgelaufen.')

async function lockUser(tx: Tx, condition: ReturnType<typeof eq>) {
  const [user] = await tx
    .select({ id: users.id, email: users.email, emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(condition)
    .for('update')
  // Deleted in the meantime, and all links with it.
  if (!user?.email) throw invalidToken()
  return { ...user, email: user.email }
}
