import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { exitRoutes } from '../exits/routes.js'
import { ledgerRoutes } from '../ledger/routes.js'
import { liveRoutes } from '../live/routes.js'
import { recurringRoutes } from '../recurring/routes.js'
import { receiptRoutes } from '../receipts/routes.js'
import { shoppingRoutes } from '../shopping/routes.js'
import { taskRoutes } from '../tasks/routes.js'
import { requireMembership } from './access.js'
import { householdRoutes } from './routes.js'

/**
 * Everything under /households/:hid. Register the routes of other areas here as well: the hook
 * then runs for them, and handlers find who is asking for which household in `req.household`.
 */
export const householdScope: FastifyPluginAsyncZod = async (app) => {
  app.decorateRequest('household')
  app.addHook('onRequest', requireMembership)
  await app.register(householdRoutes)
  await app.register(ledgerRoutes)
  await app.register(exitRoutes)
  await app.register(recurringRoutes)
  await app.register(receiptRoutes)
  await app.register(shoppingRoutes)
  await app.register(taskRoutes)
  await app.register(liveRoutes)
}
