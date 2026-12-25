import { MAX_AMOUNT } from '@wg-app/money'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { withHousehold } from '../households/access.js'
import { removePhotos } from '../receipts/store.js'
import { calendarDay, readableText, storableText } from '../validation.js'
import {
  createExpense,
  deleteEntry,
  getBalances,
  listDeletedEntries,
  listEntries,
  listHistory,
  showEntry,
  reportPayment,
  updateEntry,
  type Cursor,
} from './service.js'

// PostgreSQL returns ids in lower case; they must be comparable with those from requests.
export const id = z.uuid().toLowerCase()
export const cents = z.int().min(1).max(MAX_AMOUNT).describe('Betrag in Rappen')
const share = z.object({ memberId: id, amount: z.int().min(0).max(MAX_AMOUNT) })
export const split = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('equal'), memberIds: z.array(id) }),
  z.object({ mode: z.literal('weights'), weights: z.array(z.object({ memberId: id, weight: z.int().min(1) })) }),
  z.object({ mode: z.literal('exact'), shares: z.array(share) }),
])

const expense = z.object({
  date: calendarDay,
  description: readableText.min(1),
  amount: cents,
  payerId: id,
  split,
})
const payment = z.object({ date: calendarDay, description: readableText, amount: cents, payerId: id, toId: id })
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
export const entry = content.extend({
  id: z.uuid(),
  kind: z.enum(['expense', 'payment', 'writeOff']),
  version: z.int(),
  createdBy: z.uuid().nullable().describe('Leer, wenn die Buchung automatisch entstand'),
  createdAt: z.date(),
  deletedAt: z.date().nullable(),
  receiptIds: z.array(z.uuid()).describe('Belegfotos, ältestes zuerst'),
})
const listedEntry = entry.extend({
  deletedBy: z.uuid().nullable().optional().describe('Nur bei gelöschten Buchungen'),
  deletedByName: z.string().nullable().optional(),
})
export const transfer = z.object({ fromId: z.uuid(), toId: z.uuid(), amount: z.int() })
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
  suggestions: z.array(transfer),
})

export const cursor = z
  .string()
  .transform((text) => text.split('_'))
  .pipe(z.tuple([calendarDay, id]))
  .transform(([date, entryId]): Cursor => ({ date, id: entryId }))
export const formatCursor = (next: Cursor | null) => next && `${next.date}_${next.id}`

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
        querystring: z.object({
          cursor: cursor.optional(),
          deleted: z.enum(['true', 'false']).default('false').describe('Nur gelöschte statt der gültigen Buchungen'),
        }),
        response: { 200: z.object({ entries: z.array(listedEntry), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const list = req.query.deleted === 'true' ? listDeletedEntries : listEntries
      const page = await withHousehold(deps, req.household, (tx) => list(tx, req.query.cursor))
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
      const result = await withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        createExpense(tx, req.body, me.id, deps.config.LIMIT_ENTRIES_PER_HOUSEHOLD, deps.now()),
      )
      return reply.status(result.created ? 201 : 200).send(result.entry)
    },
  )

  app.post(
    '/payments',
    {
      schema: {
        params: ofHousehold,
        body: payment.extend({ id, date: calendarDay.optional(), description: readableText.default('') }),
        response: { 200: entry.describe('Bereits vorhanden'), 201: entry },
      },
    },
    async (req, reply) => {
      const result = await withHousehold(deps, { ...req.household, allow: 'any', lock: true }, (tx, me, status) =>
        reportPayment(tx, me, status, req.body, deps.config.LIMIT_ENTRIES_PER_HOUSEHOLD, deps.now()),
      )
      return reply.status(result.created ? 201 : 200).send(result.entry)
    },
  )

  app.put(
    '/entries/:id',
    {
      schema: {
        params: ofEntry,
        // The description may be an old one that would not be accepted any more, see updateEntry.
        body: z.discriminatedUnion('kind', [
          expense.extend({ kind: z.literal('expense'), description: storableText.min(1), version }),
          payment.extend({ kind: z.literal('payment'), description: storableText, version }),
        ]),
        response: { 200: entry },
      },
    },
    async (req) =>
      withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        updateEntry(tx, me, req.params.id, req.body, deps.config.LIMIT_ENTRIES_PER_HOUSEHOLD, deps.now()),
      ),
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
      const photos = await withHousehold(deps, { ...req.household, allow: 'any', lock: true }, (tx, me, status) =>
        deleteEntry(tx, me, status, req.params.id, req.query.version, deps.now()),
      )
      await removePhotos(deps, photos)
      return reply.status(204).send()
    },
  )

  app.get('/entries/:id', { schema: { params: ofEntry, response: { 200: listedEntry } } }, async (req) =>
    withHousehold(deps, { ...req.household, allow: 'any' }, (tx, me, status) => showEntry(tx, me, status, req.params.id)),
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
