import type { FastifyInstance, FastifyRequest } from 'fastify'
import { and, eq, gt, sql } from 'drizzle-orm'
import type { Config } from '../config.js'
import type { Db, Tx } from '../db/client.js'
import { sessions, users } from '../db/schema.js'
import { AppError } from '../errors.js'
import { usesHttps } from '../headers.js'
import { assertActingUser } from './acting-user.js'
import { createToken, hashToken } from './tokens.js'
import { DAY } from '../units.js'

/** With the prefix, browsers refuse a cookie that another host of the same domain has set. It needs HTTPS. */
const cookieName = (config: Config) => (usesHttps(config) ? '__Host-wg_session' : 'wg_session')
const LIFETIME = 90 * DAY
const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export interface User {
  id: string
  email: string
  name: string
}
/** The columns of a `User`. Only deleted accounts have no address, and these have no sessions either. */
export const publicUser = { id: users.id, email: sql<string>`${users.email}`, name: users.name }

export const foreignOrigin = () => new AppError(403, 'FOREIGN_ORIGIN', 'Die Anfrage kommt von einer fremden Seite.')
export const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Bitte melde dich an.')

declare module 'fastify' {
  interface FastifyRequest {
    /** Sets the session cookie on the response to this request; `null` removes it. */
    setSessionCookie: (token: string | null) => void
  }
}

export function registerSessionCookie(app: FastifyInstance): void {
  const secure = usesHttps(app.deps.config)
  const name = cookieName(app.deps.config)
  app.decorateRequest('setSessionCookie')
  app.addHook('onRequest', async (req, reply) => {
    req.setSessionCookie = (token) => {
      reply.setCookie(name, token ?? '', {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure,
        maxAge: token === null ? 0 : LIFETIME / 1000,
      })
    }
  })
}

/** Returns the token; the database only keeps its hash. */
export async function createSession(db: Db | Tx, userId: string, now: Date): Promise<string> {
  const token = createToken()
  await db
    .insert(sessions)
    .values({ tokenHash: hashToken(token), userId, expiresAt: new Date(now.getTime() + LIFETIME) })
  return token
}

/** The signed-in user, or 401. Extends the session. */
export async function requireUser(req: FastifyRequest): Promise<User> {
  const { db, now } = req.server.deps
  const credentials = readCredentials(req)
  const time = now()
  const [found] = credentials
    ? await db
        .select({ ...publicUser, expiresAt: sessions.expiresAt })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, credentials.tokenHash), gt(sessions.expiresAt, time)))
    : []
  if (!credentials || !found) throw unauthenticated()
  assertActingUser(req, found.id)

  const { expiresAt, ...user } = found
  req.server.rememberAccount(credentials.tokenHash, user.id)
  await req.takeSlot(user.id)
  // Once a day is enough and saves a write per request.
  if (expiresAt.getTime() - time.getTime() < LIFETIME - DAY) {
    await db
      .update(sessions)
      .set({ expiresAt: new Date(time.getTime() + LIFETIME) })
      .where(eq(sessions.tokenHash, credentials.tokenHash))
    if (credentials.fromCookie) req.setSessionCookie(credentials.token)
  }
  return user
}

/**
 * Whether the session of a request that is still running exists and belongs to this person. Unlike
 * `requireUser`, it does not extend the session.
 */
export async function hasSession(req: FastifyRequest, userId: string): Promise<boolean> {
  const { db, now } = req.server.deps
  const tokenHash = readToken(req)?.tokenHash ?? ''
  const [found] = await db
    .select({ userId: sessions.userId })
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash), eq(sessions.userId, userId), gt(sessions.expiresAt, now())))
  return found !== undefined
}

/** Ends the session of this request, if there is one. */
export async function endSession(req: FastifyRequest): Promise<void> {
  const credentials = readCredentials(req)
  // Without this, a foreign page could sign somebody out whose cookie the browser held back.
  if (!credentials) assertOwnOrigin(req)
  else {
    await req.server.deps.db.delete(sessions).where(eq(sessions.tokenHash, credentials.tokenHash))
  }
  req.setSessionCookie(null)
}

/** The token as sent, without knowing whether it is valid. */
export function readToken(req: FastifyRequest) {
  const bearer = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1]
  const token = bearer ?? req.cookies[cookieName(req.server.deps.config)]
  if (!token) return null
  return { token, tokenHash: hashToken(token), fromCookie: !bearer }
}

function readCredentials(req: FastifyRequest) {
  const credentials = readToken(req)
  // Browsers attach cookies to requests from foreign pages too, but never an Authorization header.
  if (credentials?.fromCookie) assertOwnOrigin(req)
  return credentials
}

function assertOwnOrigin(req: FastifyRequest): void {
  if (READ_ONLY_METHODS.has(req.method)) return
  // Browsers always send Origin with writes, so a missing one is rejected as well.
  if (req.headers.origin !== new URL(req.server.deps.config.PUBLIC_URL).origin) {
    throw foreignOrigin()
  }
}
