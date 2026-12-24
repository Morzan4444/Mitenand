import { setTimeout as sleep } from 'node:timers/promises'
import { and, eq, gt, lte } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { emailTokens, sessions, throttles, users } from '../db/schema.js'
import { AppError } from '../errors.js'
import { isValidInvite } from '../households/service.js'
import { enqueueMail } from '../mail/outbox.js'
import { alreadyRegisteredMail, resetMail, verificationMail } from './mails.js'
import { hashPassword, verifyPassword } from './passwords.js'
import { createSession, type User } from './sessions.js'
import { ipKey, resetThrottle, throttle } from './throttle.js'
import { createToken, hashToken } from './tokens.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const LOGINS_PER_ACCOUNT = { max: 10, windowMs: 15 * MINUTE }
const LOGINS_PER_IP = { max: 50, windowMs: 15 * MINUTE }
const VERIFICATIONS_PER_TOKEN = { max: 10, windowMs: 15 * MINUTE }
const VERIFICATIONS_PER_IP = { max: 50, windowMs: 15 * MINUTE }
const MAILS_PER_ADDRESS = { max: 5, windowMs: HOUR }
const MAILS_PER_IP = { max: 20, windowMs: HOUR }

const TOKEN_LIFETIME = { verify: 24 * HOUR, reset: HOUR }

/** Longer than the work takes for a known address, so that the duration does not reveal one. */
const MIN_DURATION = 150

const accountKey = (email: string) => `login:account:${email}`

const publicUser = { id: users.id, email: users.email, name: users.name }

interface Registration {
  email: string
  name: string
  password: string
  inviteCode?: string | undefined
}

export async function register(deps: AppDeps, input: Registration, ip: string): Promise<void> {
  const { config, db, now } = deps
  await assertMayRegister(deps, input.inviteCode)
  await throttleMails(deps, input.email, ip)
  await withMinDuration(async () => {
    const { email, name } = input
    const passwordHash = await hashPassword(input.password)
    await db.transaction(async (tx) => {
      await tx.insert(users).values({ email, name, passwordHash }).onConflictDoNothing({ target: users.email })
      const user = await lockUser(tx, eq(users.email, email))
      if (user.emailVerifiedAt) {
        await enqueueMail(tx, { to: email, ...alreadyRegisteredMail(config), priority: 'account' })
        return
      }
      await tx.update(users).set({ name, passwordHash }).where(eq(users.id, user.id))
      // The link carries the data of this registration: if somebody else registers the same address,
      // the owner still activates what they entered themselves.
      const token = await createEmailToken(tx, user.id, 'verify', now(), { name, passwordHash })
      await enqueueMail(tx, { to: email, ...verificationMail(config, token, input.inviteCode), priority: 'account' })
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
  await throttle(db, `login:ip:${ipKey(ip)}`, LOGINS_PER_IP, now())
  await throttle(db, accountKey(email), LOGINS_PER_ACCOUNT, now())

  const [found] = await db.select().from(users).where(eq(users.email, email))
  const matches = await verifyPassword(found?.passwordHash, password)
  // An unconfirmed address gets the same answer: otherwise registering it and then signing in
  // would reveal whether it already had an account.
  if (!matches || !found?.emailVerifiedAt) throw invalidCredentials()

  return db.transaction(async (tx) => {
    // A password reset in the meantime ended all sessions; the old password must not open a new one.
    const [user] = await tx
      .select(publicUser)
      .from(users)
      .where(and(eq(users.id, found.id), eq(users.passwordHash, found.passwordHash)))
      .for('share')
    if (!user) throw invalidCredentials()
    await resetThrottle(tx, accountKey(email))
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
  await throttleMails(deps, email, ip)
  await withMinDuration(() =>
    db.transaction(async (tx) => {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email))
      if (!user) return
      const token = await createEmailToken(tx, user.id, 'reset', now())
      await enqueueMail(tx, { to: email, ...resetMail(config, token), priority: 'account' })
    }),
  )
}

/** Sets a new password and ends all sessions. The link also proves that the address is right. */
export async function resetPassword(
  { db, now }: AppDeps,
  { token, password }: { token: string; password: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    const { userId, email, emailVerifiedAt } = await consumeToken(tx, token, 'reset', now())
    await tx
      .update(users)
      .set({ passwordHash: await hashPassword(password), emailVerifiedAt: emailVerifiedAt ?? now() })
      .where(eq(users.id, userId))
    await tx.delete(sessions).where(eq(sessions.userId, userId))
    await resetThrottle(tx, accountKey(email))
  })
}

export async function renameUser({ db }: AppDeps, userId: string, name: string): Promise<User> {
  const [user] = await db.update(users).set({ name }).where(eq(users.id, userId)).returning(publicUser)
  if (!user) throw new Error('signed-in user does not exist')
  return user
}

/** Removes what has expired anyway; without it the tables would only grow. */
export async function deleteExpired({ db, now }: Pick<AppDeps, 'db' | 'now'>): Promise<void> {
  for (const table of [sessions, emailTokens, throttles]) {
    await db.delete(table).where(lte(table.expiresAt, now()))
  }
}

async function throttleMails({ db, now }: AppDeps, email: string, ip: string): Promise<void> {
  await throttle(db, `mail:ip:${ipKey(ip)}`, MAILS_PER_IP, now())
  await throttle(db, `mail:address:${email}`, MAILS_PER_ADDRESS, now())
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
): Promise<string> {
  const token = createToken()
  const expiresAt = new Date(now.getTime() + TOKEN_LIFETIME[purpose])
  await tx.insert(emailTokens).values({ tokenHash: hashToken(token), userId, purpose, expiresAt, ...registration })
  return token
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
  if (!user) throw new Error('user does not exist')
  return user
}
