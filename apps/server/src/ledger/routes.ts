import { MAX_AMOUNT } from '@wg-app/money'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { withHousehold } from '../households/access.js'
import { removePhotos } from '../receipts/store.js'
import { calendarDay } from '../validation.js'
import {
  createExpense,
  createPayment,
  deleteEntry,
  getBalances,
  listEntries,
  listHistory,
  updateEntry,
  type Cursor,
} from './service.js'

// PostgreSQL returns ids in lower case; they must be comparable with those from requests.
const id = z.uuid().toLowerCase()
const cents = z.int().min(1).max(MAX_AMOUNT).describe('Betrag in Rappen')
// Neither control characters nor half surrogate pairs, which PostgreSQL cannot store.
const description = z
  .string()
  .trim()
  .max(200)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u)
const share = z.object({ memberId: id, amount: z.int().min(0).max(MAX_AMOUNT) })
const split = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('equal'), memberIds: z.array(id) }),
  z.object({ mode: z.literal('weights'), weights: z.array(z.object({ memberId: id, weight: z.int().min(1) })) }),
  z.object({ mode: z.literal('exact'), shares: z.array(share) }),
])

const expense = z.object({
  date: calendarDay,
  description: description.min(1),
  amount: cents,
  payerId: id,
  split,
})
const payment = z.object({ date: calendarDay, description, amount: cents, payerId: id, toId: id })
const version = z.int().min(1).describe('Stand, auf dem die Änderung beruht')

const content = z.object({
  date: z.string(),
  description: z.string(),
  amount: z.int(),
  payerId: z.uuid().describe('Bei einer Abschreibung die Person, deren Saldo abgeschrieben wird'),
  toId: z.uuid().nullable(),
  direction: z.enum(['debt', 'credit']).nullable(),
  split: split.nullable(),
  shares: z.array(share),
})
const entry = content.extend({
  id: z.uuid(),
  kind: z.enum(['expense', 'payment', 'writeOff']),
  version: z.int(),
  createdBy: z.uuid().nullable().describe('Leer, wenn die Buchung automatisch entstand'),
  createdAt: z.date(),
  deletedAt: z.date().nullable(),
  receiptIds: z.array(z.uuid()).describe('Belegfotos, ältestes zuerst'),
})
const change = z.object({
  actorId: z.uuid().nullable(),
  actorName: z.string().nullable(),
  at: z.date(),
  before: content,
  after: content.nullable().describe('Leer, wenn die Buchung gelöscht wurde'),
})
const balances = z.object({
  balances: z.array(
    z.object({
      memberId: z.uuid(),
      name: z.string(),
      status: z.enum(['active', 'movedOut', 'closed']),
      balance: z.int().describe('In Rappen; positiv: bekommt Geld'),
    }),
  ),
  suggestions: z.array(z.object({ fromId: z.uuid(), toId: z.uuid(), amount: z.int() })),
})

const cursor = z
  .string()
  .transform((text) => text.split('_'))
  .pipe(z.tuple([calendarDay, id]))
  .transform(([date, entryId]): Cursor => ({ date, id: entryId }))
const formatCursor = (next: Cursor | null) => next && `${next.date}_${next.id}`

const ofHousehold = z.object({ hid: z.uuid() })
const ofEntry = ofHousehold.extend({ id })

/** Routes under /households/:hid, registered in households/scope.ts. */
export const ledgerRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get(
    '/entries',
    {
      schema: {
        params: ofHousehold,
        querystring: z.object({ cursor: cursor.optional() }),
        response: { 200: z.object({ entries: z.array(entry), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const page = await withHousehold(deps, req.household, (tx) => listEntries(tx, req.query.cursor))
      return { entries: page.entries, nextCursor: formatCursor(page.next) }
    },
  )

  app.post(
    '/expenses',
    {
      schema: {
        params: ofHousehold,
        body: expense.extend({ id, date: calendarDay.optional() }),
        response: { 200: entry.describe('Bereits vorhanden'), 201: entry },
      },
    },
    async (req, reply) => {
      const result = await withHousehold(deps, req.household, (tx, me) =>
        createExpense(tx, req.body, me.id, deps.now()),
      )
      return reply.status(result.created ? 201 : 200).send(result.entry)
    },
  )

  app.post(
    '/payments',
    {
      schema: {
        params: ofHousehold,
        body: payment.extend({ id, date: calendarDay.optional(), description: description.default('') }),
        response: { 200: entry.describe('Bereits vorhanden'), 201: entry },
      },
    },
    async (req, reply) => {
      const result = await withHousehold(deps, req.household, (tx, me) =>
        createPayment(tx, req.body, me.id, deps.now()),
      )
      return reply.status(result.created ? 201 : 200).send(result.entry)
    },
  )

  app.put(
    '/entries/:id',
    {
      schema: {
        params: ofEntry,
        body: z.discriminatedUnion('kind', [
          expense.extend({ kind: z.literal('expense'), version }),
          payment.extend({ kind: z.literal('payment'), version }),
        ]),
        response: { 200: entry },
      },
    },
    async (req) =>
      withHousehold(deps, req.household, (tx, me) => updateEntry(tx, me, req.params.id, req.body, deps.now())),
  )

  app.delete(
    '/entries/:id',
    {
      schema: {
        params: ofEntry,
        querystring: z.object({ version: z.coerce.number().pipe(version) }),
        response: { 204: z.undefined().describe('Buchung löschen') },
      },
    },
    async (req, reply) => {
      const photos = await withHousehold(deps, req.household, (tx, me) =>
        deleteEntry(tx, me, req.params.id, req.query.version, deps.now()),
      )
      await removePhotos(deps, photos)
      return reply.status(204).send()
    },
  )

  app.get(
    '/entries/:id/history',
    { schema: { params: ofEntry, response: { 200: z.array(change) } } },
    async (req) => withHousehold(deps, req.household, (tx) => listHistory(tx, req.params.id)),
  )

  app.get('/balances', { schema: { params: ofHousehold, response: { 200: balances } } }, async (req) =>
    withHousehold(deps, req.household, (tx, me) => getBalances(tx, me.householdId, deps.now())),
  )
}
