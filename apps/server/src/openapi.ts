import swagger from '@fastify/swagger'
import type { FastifyInstance } from 'fastify'
import { jsonSchemaTransform, type ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'

/** Describes every route registered after it. The web app generates its typed client from this. */
export async function registerOpenApi(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: { openapi: '3.1.0', info: { title: 'Mitenand', version: '1' } },
    transform: jsonSchemaTransform,
  })
  app
    .withTypeProvider<ZodTypeProvider>()
    .get(
      '/api/v1/openapi.json',
      { schema: { hide: true, response: { 200: z.looseObject({ openapi: z.string() }) } } },
      async () => app.swagger() as { openapi: string },
    )
}
