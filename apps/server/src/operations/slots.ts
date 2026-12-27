import type { FastifyInstance } from 'fastify'
import { AppError } from '../errors.js'

/** So that one account cannot occupy all connections to the database. */
const MAX_ACTIVE = 3
/** More than any page of the web app loads at once, also in several tabs. */
const MAX_WAITING = 100
/** Tests shorten these. */
export const slotTimes = {
  wait: 10_000,
  /** For a photo that has already been received: sending all of it again would cost more. */
  waitAgain: 60_000,
  /** Longer than a statement can still be running in the database after the connection was closed. */
  afterClose: 20_000,
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Waits until only a few requests of this account are running. Repeating it within a request does nothing. */
    takeSlot: (userId: string) => Promise<void>
    /** Runs something long that does not need the database, and lets other requests pass meanwhile. */
    outsideOfSlot: <T>(fn: () => Promise<T>) => Promise<T>
    /** Called once the answer is ready. */
    endSlot: () => void
  }
}

interface Account {
  active: number
  waiting: Set<() => void>
}

/**
 * Lets only a few requests of each account run at the same time; others wait for a moment. The counts
 * live in memory, like those of the request limit.
 */
export function registerSlots(app: FastifyInstance): void {
  const accounts = new Map<string, Account>()

  const release = (userId: string) => {
    const account = accounts.get(userId)!
    const [next] = account.waiting
    // The place is handed over, so nobody who comes later can take it first.
    if (next) return next()
    account.active--
    if (account.active === 0) accounts.delete(userId)
  }

  const acquire = async (userId: string, ms: number, closed: AbortSignal) => {
    const account = accounts.get(userId) ?? { active: 0, waiting: new Set() }
    accounts.set(userId, account)
    if (account.active < MAX_ACTIVE) {
      account.active++
      return
    }
    if (account.waiting.size >= MAX_WAITING) throw tooMany()
    await new Promise<void>((resolve, reject) => {
      const finish = (settle: () => void) => () => {
        clearTimeout(timer)
        closed.removeEventListener('abort', giveUp)
        account.waiting.delete(start)
        settle()
      }
      const start = finish(resolve)
      const giveUp = finish(() => reject(tooMany()))
      const timer = setTimeout(giveUp, ms)
      closed.addEventListener('abort', giveUp)
      account.waiting.add(start)
    })
  }

  app.decorateRequest('takeSlot')
  app.decorateRequest('outsideOfSlot')
  app.decorateRequest('endSlot')
  app.addHook('onRequest', async (req, reply) => {
    let owner: string | undefined
    let holds = false
    const closed = new AbortController()
    const take = async (userId: string, ms: number) => {
      // Nobody waits for the answer any more.
      if (closed.signal.aborted) throw tooMany()
      await acquire(userId, ms, closed.signal)
      holds = true
    }
    req.endSlot = () => {
      if (holds) release(owner!)
      holds = false
    }
    req.takeSlot = async (userId) => {
      if (owner !== undefined) return
      owner = userId
      await take(userId, slotTimes.wait)
      // Only now: the answers to those before it may have been left unread.
      app.assertReadsAnswers(`account:${userId}`)
    }
    req.outsideOfSlot = async (fn) => {
      if (owner === undefined) return fn()
      req.endSlot()
      const result = await fn()
      await take(owner, slotTimes.waitAgain)
      return result
    }
    reply.raw.once('close', () => {
      closed.abort()
      // Whoever hangs up does not get the place back early, because the work goes on. The hook below
      // gives it back, except when Fastify has nothing to send any more.
      if (holds) setTimeout(req.endSlot, slotTimes.afterClose).unref()
    })
  })
  // Before the answer is sent, so that a slow connection does not hold up the others.
  app.addHook('onSend', async (req) => req.endSlot?.())
}

const tooMany = () =>
  new AppError(429, 'TOO_MANY_REQUESTS', 'Zu viele Anfragen gleichzeitig. Bitte später erneut versuchen.')
