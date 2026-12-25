import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser } from '../auth/sessions.js'
import { calendarDay, displayName } from '../validation.js'
import { withHousehold } from './access.js'
import { isTimeZone } from './dates.js'
import { updateMember } from './members.js'
import {
  acceptInvite,
  createHousehold,
  createInvite,
  getHousehold,
  listHouseholds,
  listInvites,
  listMembersFor,
  revokeInvite,
  showInvite,
  updateHousehold,
} from './service.js'

const currency = z.enum(['CHF', 'EUR', 'USD', 'GBP'])
const timezone = z.string().max(64).refine(isTimeZone)
const role = z.enum(['admin', 'member'])
export const status = z.enum(['active', 'movedOut', 'closed'])

const household = z.object({
  id: z.uuid(),
  name: z.string(),
  currency,
  timezone: z.string(),
  me: z.object({ id: z.uuid(), role, status }).describe('Eigene Mitgliedschaft'),
  openSettlements: z
    .array(z.uuid())
    .describe('Eigene Mitgliedschaften nach dem Auszug, deren Schlussabrechnung nicht abgeschlossen ist'),
})
export const member = z.object({
  id: z.uuid(),
  name: z.string(),
  role,
  joinedOn: z.string(),
  leftOn: z.string().nullable(),
  status,
  exitSetByAdmin: z.boolean().describe('Nur Admins können diesen Auszug zurücknehmen oder verschieben'),
})
const listedMember = member.extend({
  isSelf: z.boolean().describe('Auch bei früheren eigenen Mitgliedschaften'),
})
const invite = z.object({ id: z.uuid(), code: z.string(), expiresAt: z.date() })
const code = z.object({ code: z.string().regex(/^[\w-]{1,100}$/) })
const ofHousehold = z.object({ hid: z.uuid() })

const notEmpty = (changes: object) => Object.values(changes).some((value) => value !== undefined)

/** Routes for people who are not, or not yet, acting inside a household. */
export const publicHouseholdRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/households', { schema: { response: { 200: z.array(household) } } }, async (req) =>
    listHouseholds(deps, (await requireUser(req)).id),
  )

  app.post(
    '/households',
    {
      schema: {
        body: z.object({
          name: displayName,
          currency: currency.default('CHF'),
          timezone: timezone.default('Europe/Zurich'),
        }),
        response: { 201: household },
      },
    },
    async (req, reply) => {
      const { id } = await requireUser(req)
      return reply.status(201).send(await createHousehold(deps, id, req.body))
    },
  )

  app.get(
    '/invites/:code',
    { schema: { params: code, response: { 200: z.object({ householdName: z.string(), valid: z.boolean() }) } } },
    async (req) => showInvite(deps, req.params.code),
  )

  app.post('/invites/:code/accept', { schema: { params: code, response: { 200: household } } }, async (req) =>
    acceptInvite(deps, (await requireUser(req)).id, req.params.code),
  )
}

/** Routes under /households/:hid, registered in scope.ts. */
export const householdRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('', { schema: { params: ofHousehold, response: { 200: household } } }, async (req) =>
    withHousehold(deps, req.household, (tx, me) => getHousehold(tx, me, deps.now())),
  )

  app.patch(
    '',
    {
      schema: {
        params: ofHousehold,
        body: z.object({ name: displayName, currency, timezone }).partial().refine(notEmpty),
        response: { 200: household },
      },
    },
    async (req) =>
      withHousehold(deps, { ...req.household, admin: true }, (tx, me) =>
        updateHousehold(tx, me, req.body, deps.now()),
      ),
  )

  app.get('/members', { schema: { params: ofHousehold, response: { 200: z.array(listedMember) } } }, async (req) =>
    withHousehold(deps, req.household, (tx, me) => listMembersFor(tx, me, deps.now())),
  )

  app.patch(
    '/members/:mid',
    {
      schema: {
        params: ofHousehold.extend({ mid: z.uuid() }),
        body: z.object({ role, joinedOn: calendarDay }).partial().refine(notEmpty),
        response: { 200: member },
      },
    },
    async (req) =>
      withHousehold(deps, { ...req.household, admin: true }, (tx) =>
        updateMember(tx, req.params.mid, req.body, deps.now()),
      ),
  )

  app.get('/invites', { schema: { params: ofHousehold, response: { 200: z.array(invite) } } }, async (req) =>
    withHousehold(deps, { ...req.household, admin: true, lock: false }, (tx, me) =>
      listInvites(tx, me.householdId, deps.now()),
    ),
  )

  app.post('/invites', { schema: { params: ofHousehold, response: { 201: invite } } }, async (req, reply) => {
    const created = await withHousehold(deps, { ...req.household, admin: true }, (tx, me) =>
      createInvite(tx, me.householdId, deps.now()),
    )
    return reply.status(201).send(created)
  })

  app.delete(
    '/invites/:iid',
    {
      schema: {
        params: ofHousehold.extend({ iid: z.uuid() }),
        response: { 204: z.undefined().describe('Einladung widerrufen') },
      },
    },
    async (req, reply) => {
      await withHousehold(deps, { ...req.household, admin: true }, (tx, me) =>
        revokeInvite(tx, me.householdId, req.params.iid, deps.now()),
      )
      return reply.status(204).send()
    },
  )
}
