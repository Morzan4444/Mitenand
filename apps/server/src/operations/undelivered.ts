import { ServerResponse, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import type { Socket } from 'node:net'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { AppError } from '../errors.js'
import { MB, MINUTE } from '../units.js'

/**
 * How long a connection may stand still, in both directions. With an answer on its way, Node allows
 * up to twice as long, and starts anew whenever the client has taken something. Tests shorten it.
 */
export const connectionTimes = { stalled: MINUTE }

/**
 * Bytes, because it is the memory that runs out: a number that is safe for the largest answers would
 * be too small for a page with many photos. An address can stand for many people, who load the web
 * app at the same moment. Tests lower these.
 */
export const undeliveredLimits = { account: 8 * MB, ip: 32 * MB }
/**
 * What a request counts at least, from its beginning. A file is read piece by piece, as the client
 * takes it, so that only about this much of it waits in memory, whatever its size.
 */
const MIN_BYTES = 64 * 1024

/**
 * How many requests one connection may send ahead of their answers. Browsers and reverse proxies wait
 * for each answer. Everything beyond is an attack: 64 KB hold more than a thousand small requests.
 */
const MAX_AHEAD = 4

declare module 'fastify' {
  interface FastifyInstance {
    /** Throws 429 if this client leaves too much unread. For keys from `clientKey`. */
    assertReadsAnswers: (key: string) => void
    /** For tests: the bytes that wait, by client. */
    undelivered: ReadonlyMap<string, number>
  }
}

/**
 * Keeps clients from filling the memory with answers that they never read: counts what was handed to
 * the connection and not yet taken over by the system, and refuses further requests above a limit.
 * Register it after the request limit, and before the slots: a request that waits there only starts
 * once the answer before it is counted.
 */
export function registerUndelivered(app: FastifyInstance): void {
  skipAfterReset(app.server)
  const waiting = new Map<string, number>()

  const add = (key: string, bytes: number) => {
    const sum = (waiting.get(key) ?? 0) + bytes
    if (sum > 0) waiting.set(key, sum)
    else waiting.delete(key)
  }

  /** Until all of it is with the system, or the connection is gone. */
  const count = (req: FastifyRequest, reply: FastifyReply, bytes: number) => {
    // Streams of events have their own rules, see live/routes.ts.
    if (req.routeOptions.config.endsWithClient) return
    // The client has left. Nothing is sent any more, and nothing would tell the end.
    if (reply.raw.destroyed) return
    const key = app.clientKey(req)
    add(key, bytes)
    reply.raw.once('close', () => add(key, -bytes))
  }

  app.decorate('undelivered', waiting)
  app.decorate('assertReadsAnswers', (key: string) => {
    const limit = key.startsWith('ip:') ? undeliveredLimits.ip : undeliveredLimits.account
    if ((waiting.get(key) ?? 0) < limit) return
    throw new AppError(429, 'TOO_MANY_REQUESTS', 'Zu viele Antworten sind noch unterwegs. Bitte später erneut versuchen.')
  })
  app.addHook('onRequest', async (req, reply) => {
    // Without a listener, Node closes the connection. Work that takes long is no reason for that:
    // a photo can wait for its turn, and an upload has a deadline of its own.
    reply.raw.on('timeout', (socket: Socket) => {
      // Reset, so that the system does not hold on to the rest either.
      if (reply.raw.headersSent) socket.resetAndDestroy()
      else socket.setTimeout(connectionTimes.stalled)
    })
    // Whoever watches over the server must always get an answer.
    if (req.routeOptions.url !== '/healthz') app.assertReadsAnswers(app.clientKey(req))
    // Already now, or a burst of requests would pass before the first of their answers counts.
    count(req, reply, MIN_BYTES)
  })
  app.addHook('onSend', async (req, reply, payload) => {
    const bytes = typeof payload === 'string' || Buffer.isBuffer(payload) ? Buffer.byteLength(payload) : 0
    if (bytes > MIN_BYTES) count(req, reply, bytes - MIN_BYTES)
  })
}

const unanswered = new WeakMap<Socket, number>()

/**
 * Resets connections with too many requests at once, whatever they ask for. Node creates one of these
 * for every request, also for those that it answers itself because their headers are wrong.
 */
export class CountedResponse<Req extends IncomingMessage = IncomingMessage> extends ServerResponse<Req> {
  constructor(...args: ConstructorParameters<typeof ServerResponse<Req>>) {
    super(...args)
    const [{ socket }] = args
    // The rest of what had arrived before the reset.
    if (socket.destroyed) return
    const count = unanswered.get(socket) ?? 0
    if (count >= MAX_AHEAD) {
      socket.resetAndDestroy()
      return
    }
    unanswered.set(socket, count + 1)
    // Comes after every end: all of it is with the system, or the connection is gone.
    this.once('close', () => unanswered.set(socket, unanswered.get(socket)! - 1))
  }
}

/**
 * Not in a hook: Node reads all requests that have arrived in one go, and what Fastify creates for
 * them before the reset takes effect would fill the memory.
 */
function skipAfterReset(server: Server): void {
  const [handle] = server.listeners('request') as RequestListener[]
  server.removeAllListeners('request')
  server.on('request', (req, res) => {
    if (!req.socket.destroyed) handle!(req, res)
  })
}
