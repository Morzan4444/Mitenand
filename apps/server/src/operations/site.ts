import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'

const site = z.object({
  imprintUrl: z.string().nullable(),
  privacyUrl: z.string().nullable(),
  sourceUrl: z.string().describe('Quellcode der Version, die hier läuft'),
})

/** What everybody may know about this server, also without an account. */
export const siteRoutes: FastifyPluginAsyncZod = async (app) => {
  const { IMPRINT_URL, PRIVACY_URL, SOURCE_URL } = app.deps.config
  app.get('/site', { schema: { response: { 200: site } } }, async () => ({
    imprintUrl: IMPRINT_URL ?? null,
    privacyUrl: PRIVACY_URL ?? null,
    sourceUrl: SOURCE_URL,
  }))
}
