import type { FastifyInstance, FastifyRequest } from 'fastify'
import { readToken } from '../auth/sessions.js'
import { ipKey } from '../auth/throttle.js'
import { AppError } from '../errors.js'
import { MINUTE } from '../units.js'

declare module 'fastify' {
  interface FastifyInstance {
    /** Lets further requests with this token count for the account instead of the IP address. */
    rememberAccount: (tokenHash: string, userId: string) => void
    /** Whom a request counts for: "account:…" or, without a known session, "ip:…". */
    clientKey: (req: FastifyRequest) => string
  }
}

/**
 * Limits the requests to the API per minute, for each account or, without a known session, each IP
 * address. The counts live in memory: the app runs as a single server, and losing them in a restart
 * does no harm. With several servers, each would allow the full number. Register it after the cookies.
 */
export function registerRequestLimit(app: FastifyInstance): void {
  const { config, now } = app.deps
  const max = config.LIMIT_REQUESTS_PER_MINUTE
  let windowStart = 0
  let counts = new Map<string, number>()
  // Sessions used in this minute and in the one before; all others are forgotten, so that the
  // memory in use stays small.
  let accounts = new Map<string, string>()
  let earlierAccounts = accounts

  const startWindow = (time: number) => {
    if (time >= windowStart && time - windowStart < MINUTE) return
    windowStart = time
    counts = new Map()
    earlierAccounts = accounts
    accounts = new Map()
  }

  const clientKey = (req: FastifyRequest) => {
    startWindow(now().getTime())
    const tokenHash = readToken(req)?.tokenHash
    const userId = tokenHash && (accounts.get(tokenHash) ?? earlierAccounts.get(tokenHash))
    // There is no address any more once the connection was reset.
    if (!tokenHash || !userId) return `ip:${ipKey((req.ip as string | undefined) ?? '')}`
    accounts.set(tokenHash, userId)
    return `account:${userId}`
  }

  app.decorate('clientKey', clientKey)
  app.decorate('rememberAccount', (tokenHash: string, userId: string) => void accounts.set(tokenHash, userId))
  app.addHook('onRequest', async (req, reply) => {
    if (max === 0) return
    // Not for health checks and the web app. Its route also matches unknown addresses of the API, and
    // without the web app these have no route. The route is needed for addresses like "/%61pi/…".
    const route = req.routeOptions.url
    const isApi = route === undefined || route.startsWith('/api/') || /^\/api(\/|\?|$)/.test(req.url)
    if (!isApi) return

    const time = now().getTime()
    const key = clientKey(req)
    const count = (counts.get(key) ?? 0) + 1
    if (count > max) {
      reply.header('retry-after', Math.ceil((windowStart + MINUTE - time) / 1000))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Zu viele Anfragen. Bitte später erneut versuchen.')
    }
    counts.set(key, count)
  })
}
