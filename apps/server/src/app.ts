import cookie from '@fastify/cookie'
import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify'
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { authRoutes } from './auth/routes.js'
import { registerSessionCookie } from './auth/sessions.js'
import type { Config } from './config.js'
import type { Db } from './db/client.js'
import { AppError, errorHandler, sendNotFound } from './errors.js'
import { registerHeaders, setHeaders } from './headers.js'
import { logController, loggerOptions } from './logging.js'
import { publicHouseholdRoutes } from './households/routes.js'
import { householdScope } from './households/scope.js'
import type { Bus } from './live/bus.js'
import { registerOpenApi } from './openapi.js'
import { accountRoutes } from './operations/account.js'
import { operatorRoutes } from './operations/operator.js'
import { registerRequestLimit } from './operations/request-limit.js'
import { siteRoutes } from './operations/site.js'
import { registerSlots } from './operations/slots.js'
import { connectionTimes, CountedResponse, registerUndelivered } from './operations/undelivered.js'

export interface AppDeps {
  config: Config
  db: Db
  now: () => Date
  bus: Bus
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: AppDeps
  }
}

/** For receiving a whole request. Longer than the deadline that uploads have for themselves. */
const REQUEST_TIMEOUT = 5 * 60_000

/** `onRoute` is told about every route; the tests use it to check all of them. */
export async function buildApp(deps: AppDeps, onRoute?: (route: RouteOptions) => void): Promise<FastifyInstance> {
  const { config, db } = deps
  const app = Fastify({
    logger: config.NODE_ENV !== 'test' && loggerOptions,
    logController,
    // Without it, a client that stays silent could keep its connection forever.
    requestTimeout: REQUEST_TIMEOUT,
    // Nor with an answer that it does not read.
    connectionTimeout: connectionTimes.stalled,
    // Nor may it send many requests without waiting for the answers.
    http: { ServerResponse: CountedResponse },
    // Counted from this server outwards: what comes before the entries of our own proxies was
    // written by the client itself.
    trustProxy: (_address: string, hop: number) => hop < config.TRUST_PROXY,
    // Undecodable addresses and overlong ids, for which Fastify would answer in its own format.
    frameworkErrors: (_error, _req, reply) => {
      setHeaders(config, reply)
      sendNotFound(reply)
    },
  })
  app.decorate('deps', deps)
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler(errorHandler)
  registerHeaders(app)
  if (onRoute) app.addHook('onRoute', onRoute)
  app.setNotFoundHandler((_req, reply) => sendNotFound(reply))

  app.withTypeProvider<ZodTypeProvider>().get(
    '/healthz',
    { schema: { response: { 200: z.object({ status: z.literal('ok') }) } } },
    async () => {
      try {
        await db.execute(sql`select 1`)
      } catch (cause) {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Die Datenbank ist nicht erreichbar.', { cause })
      }
      return { status: 'ok' as const }
    },
  )

  await registerOpenApi(app)
  await app.register(cookie)
  registerSessionCookie(app)
  registerRequestLimit(app)
  registerUndelivered(app)
  registerSlots(app)
  await app.register(authRoutes, { prefix: '/api/v1' })
  await app.register(accountRoutes, { prefix: '/api/v1' })
  await app.register(siteRoutes, { prefix: '/api/v1' })
  await app.register(operatorRoutes, { prefix: '/api/v1' })
  await app.register(publicHouseholdRoutes, { prefix: '/api/v1' })
  await app.register(householdScope, { prefix: '/api/v1/households/:hid' })

  return app
}
