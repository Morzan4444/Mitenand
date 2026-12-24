import { eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { AppDeps } from '../app.js'
import { requireUser } from '../auth/sessions.js'
import { users } from '../db/schema.js'
import { notFound } from '../errors.js'
import { loadUsage } from './limits.js'

const usage = {
  used: z.int(),
  limit: z.int().nullable().describe('Leer, wenn die Grenze ausgeschaltet ist'),
  warning: z.boolean().describe('Mindestens 80 Prozent der Grenze sind erreicht'),
}
const stats = z.object({
  accounts: z.int().describe('Konten mit bestätigter Adresse'),
  households: z.object(usage),
  receipts: z.object({
    usedBytes: z.int(),
    largestHouseholdBytes: z.int(),
    limitPerHouseholdBytes: usage.limit,
    householdsNearLimit: z.int(),
    warning: usage.warning,
  }),
  storage: z.object(usage).describe('Bytes der Fotos aller WGs zusammen'),
  emailsToday: z.object({ ...usage, waiting: z.int() }).describe('Seit Mitternacht UTC'),
})

/** For the people who run the server. Shows numbers only, never anything from a household. */
export const operatorRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/operator/stats', { schema: { response: { 200: stats } } }, async (req) => {
    await requireOperator(deps, (await requireUser(req)).id)
    return loadUsage(deps)
  })
}

/** Everybody else gets the same answer as for an address that does not exist. */
async function requireOperator({ config, db }: AppDeps, userId: string): Promise<void> {
  const [user] = await db
    .select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, userId))
  if (!user?.email || !user.emailVerifiedAt || !config.OPERATOR_EMAILS.includes(user.email)) throw notFound()
}
