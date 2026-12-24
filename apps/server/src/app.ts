import Fastify, { type FastifyInstance } from 'fastify'
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Config } from './config.js'
import type { Db } from './db/client.js'
import { AppError, errorBody, errorHandler } from './errors.js'

export interface AppDeps {
  config: Config
  db: Db
  now: () => Date
}

export async function buildApp({ config, db }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: config.NODE_ENV !== 'test' })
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

  return app
}
