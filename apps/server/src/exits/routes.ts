import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { AppError } from '../errors.js'
import { withHousehold } from '../households/access.js'
import { deleteAfterExit } from '../households/unused.js'
import { member, status } from '../households/routes.js'
import { cents, cursor, entry, formatCursor, id, split, transfer } from '../ledger/routes.js'
import { calendarDay } from '../validation.js'
import { closeSettlement, getSettlement, setExit, waive, withdrawExit, writeOff } from './service.js'

const params = z.object({ hid: z.uuid(), mid: id })
const settling = z.object({ id, amount: cents, split })
const booked = { 200: entry.describe('Bereits vorhanden'), 201: entry }

/** Tells people with the same name apart. */
const stay = member.pick({ joinedOn: true, leftOn: true, status: true }).describe('Nur, wenn der Name mehrmals vorkommt')

/** Routes under /households/:hid/members/:mid, registered in households/scope.ts. */
export const exitRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.put(
    '/members/:mid/exit',
    {
      schema: {
        params,
        body: z.object({ leftOn: calendarDay.describe('Letzter Tag in der WG') }),
        response: { 200: member },
      },
    },
    async (req) => {
      const left = await withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        setExit(tx, me, req.params.mid, req.body.leftOn, deps.now(), deps.config.LIMIT_MEMBERS),
      )
      await deleteAfterExit(deps, req.params.hid, req.log)
      return left
    },
  )

  app.delete(
    '/members/:mid/exit',
    { schema: { params, response: { 204: z.undefined().describe('Austritt zurücknehmen') } } },
    async (req, reply) => {
      await withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        withdrawExit(tx, me, req.params.mid, deps.now()),
      )
      return reply.status(204).send()
    },
  )

  app.get(
    '/members/:mid/settlement',
    {
      schema: {
        params,
        querystring: z.object({ cursor: cursor.optional() }),
        response: {
          200: z.object({
            status,
            balance: z.int().describe('In Rappen; positiv: bekommt Geld'),
            transfers: z.array(transfer),
            entries: z.array(entry).describe('Neueste zuerst; alles andere gilt für die ganze Abrechnung'),
            nextCursor: z.string().nullable(),
            members: z
              .array(member.pick({ id: true, name: true }).extend({ stay: stay.optional() }))
              .describe('Alle, die darin vorkommen'),
          }),
        },
      },
    },
    async (req) => {
      const { next, ...settlement } = await withHousehold(
        deps,
        { ...req.household, allow: 'any', snapshot: true },
        (tx, me, myStatus) => getSettlement(tx, me, myStatus, req.params.mid, req.query.cursor, deps.now()),
      )
      return { ...settlement, nextCursor: formatCursor(next) }
    },
  )

  app.post('/members/:mid/write-off', { schema: { params, body: settling, response: booked } }, async (req, reply) => {
    const result = await withHousehold(deps, { ...req.household, admin: true }, (tx, me) =>
      writeOff(tx, me, req.params.mid, req.body, deps.config.LIMIT_ENTRIES_PER_HOUSEHOLD, deps.now()),
    )
    return reply.status(result.created ? 201 : 200).send(result.entry)
  })

  app.post('/members/:mid/waive', { schema: { params, body: settling, response: booked } }, async (req, reply) => {
    const result = await withHousehold(deps, { ...req.household, allow: 'any', lock: true }, (tx, me) =>
      waive(tx, me, req.params.mid, req.body, deps.config.LIMIT_ENTRIES_PER_HOUSEHOLD, deps.now()),
    )
    return reply.status(result.created ? 201 : 200).send(result.entry)
  })

  app.post('/members/:mid/close', { schema: { params, response: { 200: member } } }, async (req) => {
    const closed = await withHousehold(deps, { ...req.household, admin: true }, (tx) =>
      closeSettlement(tx, req.params.mid, deps.config.LIMIT_ENTRIES_PER_HOUSEHOLD, deps.now()),
    )
    if (!closed) {
      throw new AppError(409, 'BALANCE_NOT_ZERO', 'Die Abrechnung lässt sich erst mit Saldo 0 abschliessen.')
    }
    return closed
  })
}
