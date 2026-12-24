import cookie from '@fastify/cookie'
import Fastify, { type FastifyInstance } from 'fastify'
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { authRoutes } from './auth/routes.js'
import { registerSessionCookie } from './auth/sessions.js'
import type { Config } from './config.js'
import type { Db } from './db/client.js'
import { AppError, errorBody, errorHandler } from './errors.js'

export interface AppDeps {
  config: Config
  db: Db
  now: () => Date
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: AppDeps
  }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps
  const app = Fastify({ logger: config.NODE_ENV !== 'test' })
  app.decorate('deps', deps)
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler(errorHandler)
  app.setNotFoundHandler((_req, reply) => reply.status(404).send(errorBody('NOT_FOUND', 'Nicht gefunden.')))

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

  await app.register(cookie)
  registerSessionCookie(app)
  await app.register(authRoutes, { prefix: '/api/v1' })

  return app
}
