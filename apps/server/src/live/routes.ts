import type { ServerResponse } from 'node:http'
import { finished, Readable } from 'node:stream'
import type { FastifyReply } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { foreignOrigin, hasSession, unauthenticated } from '../auth/sessions.js'
import { AppError, loggable } from '../errors.js'
import { withHousehold } from '../households/access.js'
import { MINUTE, SECOND } from '../units.js'

/** Tests shorten these. */
export const liveTimes = {
  /** Shorter than proxies wait before they close a silent connection. */
  keepAlive: 25 * SECOND,
  /** How long somebody without access still learns that something has changed, but not what. */
  check: MINUTE,
}
/** Open streams. Tests lower these. */
export const liveLimits = { perAccount: 5, total: 1000 }
/** After so many in a row, nobody knows any more whether the access still exists. */
const MAX_FAILED_CHECKS = 3
/** In bytes, on top of what the connection itself holds back. More only gathers if nobody reads. */
const MAX_UNREAD = 1024

interface Connection {
  userId: string
  isEnding: boolean
  res: ServerResponse
  /** Sends what is given, if anything, and ends the stream. */
  end: (last?: string) => void
}

const message = (event: string, data: string) => `event: ${event}\ndata: ${data}\n\n`

/** Routes under /households/:hid, registered in households/scope.ts. */
export const liveRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app
  /** From the oldest to the latest. */
  const open = new Set<Connection>()
  let isClosing = false
  // The server waits for all answers before it stops, and these never end by themselves.
  app.addHook('preClose', async () => {
    isClosing = true
    for (const { res } of open) res.destroy()
  })

  /** Ends the oldest connection of somebody who has too many. */
  const makeRoom = (userId: string, reply: FastifyReply) => {
    const own = [...open].filter((connection) => connection.userId === userId && !connection.isEnding)
    const oldest = own.length >= liveLimits.perAccount ? own[0] : undefined
    if (isClosing || (!oldest && open.size >= liveLimits.total)) {
      reply.header('retry-after', 30)
      throw new AppError(503, 'SERVER_BUSY', 'Der Server ist gerade ausgelastet. Bitte später erneut versuchen.')
    }
    // Without the message, its window would connect again and end the next one, and so on.
    oldest?.end(message('bye', 'replaced'))
  }

  app.get(
    '/events',
    {
      // An answer to HEAD would be a stream that nobody reads.
      exposeHeadRoute: false,
      config: { endsWithClient: true },
      schema: {
        description:
          'Server-Sent Events. «change» mit «shopping», «tasks» oder «all»: Das Genannte neu laden, ebenso alles ' +
          'nach jedem Verbinden. «bye»: Ein anderes Fenster hat den Platz übernommen, nicht von selbst neu verbinden.',
        params: z.object({ hid: z.uuid() }),
        response: {
          200: {
            description: 'Endet erst, wenn der Zugang wegfällt oder der Server stoppt',
            content: { 'text/event-stream': { schema: z.custom<Readable>() } },
          },
        },
      },
    },
    async (req, reply) => {
      // Browsers send the cookie from other subdomains as well. A page there could not read anything,
      // but take away the few connections of this person. Older browsers do not say where it comes from.
      if ((req.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') throw foreignOrigin()
      const { household } = req
      const res = reply.raw
      const checkMembership = () => withHousehold(deps, household, async () => {})
      await checkMembership()
      // Whoever has left in the meantime must not take the place of a window that is still open.
      if (res.destroyed) return reply.send(Readable.from([]))
      // From here on nothing waits, so that no other request comes in between.
      makeRoom(household.userId, reply)

      const stream = new Readable({ highWaterMark: MAX_UNREAD, read() {} })
      const send = (text: string) => {
        if (!stream.push(text)) res.destroy()
      }
      let failedChecks = 0
      const checkAccess = async () => {
        try {
          if (!(await hasSession(req, household.userId))) throw unauthenticated()
          await checkMembership()
          failedChecks = 0
        } catch (error) {
          if (error instanceof AppError) return connection.end()
          // Says nothing about the access. Ending all streams at once would only add to the load.
          req.log.warn(loggable(error))
          if (++failedChecks >= MAX_FAILED_CHECKS) connection.end()
        }
      }
      const unsubscribe = deps.bus.subscribe(household.householdId, (change) => send(message('change', change)))
      const keepAlive = setInterval(() => send(':\n\n'), liveTimes.keepAlive)
      const check = setInterval(checkAccess, liveTimes.check)
      const stop = () => {
        unsubscribe()
        clearInterval(keepAlive)
        clearInterval(check)
      }
      const connection: Connection = {
        userId: household.userId,
        isEnding: false,
        res,
        end(last) {
          if (connection.isEnding) return
          connection.isEnding = true
          stop()
          // Whoever has not even read the messages before would keep the connection open.
          if (res.writableLength > 0) return void res.destroy()
          if (last) stream.push(last)
          stream.push(null)
        },
      }
      open.add(connection)
      // Also called if the client has already left.
      finished(res, () => {
        stop()
        open.delete(connection)
      })

      // The headers only leave together with the first content.
      send(':\n\n')
      return reply.headers({ 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' }).send(stream)
    },
  )
}
