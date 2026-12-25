import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { withHousehold } from '../households/access.js'
import { id, readableText } from '../validation.js'
import { addItem, changeItem, listItems, removeItems } from './service.js'

const name = readableText.min(1).max(100)
const quantity = readableText
  .max(40)
  .nullable()
  .transform((text) => text || null)
const item = z.object({
  id: z.uuid(),
  name: z.string(),
  quantity: z.string().nullable(),
  addedBy: z.uuid(),
  addedByName: z.string(),
  createdAt: z.date(),
  checkedAt: z.date().nullable(),
  checkedByName: z.string().nullable(),
})
const added = z.object({ item: item.nullable().describe('Leer, wenn der Eintrag inzwischen entfernt wurde') })

const ofHousehold = z.object({ hid: z.uuid() })
const ofItem = ofHousehold.extend({ id })

/** Routes under /households/:hid, registered in households/scope.ts. */
export const shoppingRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get(
    '/shopping',
    { schema: { params: ofHousehold, response: { 200: z.object({ items: z.array(item) }) } } },
    async (req) => ({ items: await withHousehold(deps, req.household, (tx) => listItems(tx)) }),
  )

  app.post(
    '/shopping',
    {
      schema: {
        params: ofHousehold,
        body: z.object({ id, name, quantity: quantity.default(null) }),
        response: { 200: added.describe('Schon bekannt, nichts geändert'), 201: added },
      },
    },
    async (req, reply) => {
      const { item, created } = await withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        addItem(tx, me, req.body, deps.config.LIMIT_SHOPPING_ITEMS, deps.now()),
      )
      return reply.status(created ? 201 : 200).send({ item })
    },
  )

  app.patch(
    '/shopping/:id',
    {
      schema: {
        params: ofItem,
        body: z
          .object({ name, quantity, checked: z.boolean() })
          .partial()
          .refine((changes) => Object.values(changes).some((value) => value !== undefined)),
        response: { 200: item },
      },
    },
    async (req) =>
      withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        changeItem(tx, me, req.params.id, req.body, deps.now()),
      ),
  )

  app.post(
    '/shopping/remove',
    {
      schema: {
        params: ofHousehold,
        body: z.object({ ids: z.array(id).min(1).max(300) }),
        response: { 204: z.undefined().describe('Entfernt; Unbekanntes und schon Entferntes wird übergangen') },
      },
    },
    async (req, reply) => {
      await withHousehold(deps, { ...req.household, lock: true }, (tx, me) => removeItems(tx, me, req.body.ids, deps.now()))
      return reply.status(204).send()
    },
  )
}
