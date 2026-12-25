import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { withHousehold } from '../households/access.js'
import { cents, id, split } from '../ledger/routes.js'
import { calendarDay, readableText } from '../validation.js'
import { createTemplate, deleteTemplate, listTemplates, resumeTemplate, updateTemplate } from './service.js'

const [equal, weights, exact] = split.options
const recurringSplit = z.discriminatedUnion('mode', [
  equal.extend({
    memberIds: z
      .union([z.literal('all'), equal.shape.memberIds])
      .describe('«all»: alle, die am Fälligkeitstag in der WG wohnen'),
  }),
  weights,
  exact,
])
const rhythm = z.object({ unit: z.enum(['week', 'month', 'year']), interval: z.int().min(1).max(120) })

const content = z.object({
  description: readableText.min(1),
  amount: cents,
  payerId: id,
  split: recurringSplit,
  rhythm,
  startOn: calendarDay,
  endOn: calendarDay.nullable().describe('Letzter möglicher Termin'),
})
const resume = z.object({
  skipMissed: z.boolean().default(false).describe('Ausgelassene Termine vor heute nicht nachtragen; bei ENTRY_LIMIT auch den von heute nicht'),
})
const template = z.object({
  id: z.uuid(),
  description: z.string(),
  amount: z.int(),
  payerId: z.uuid(),
  split: recurringSplit,
  rhythm,
  startOn: z.string(),
  endOn: z.string().nullable(),
  pausedReason: z.enum(['PAYER_LEFT', 'SPLIT_INVALID', 'ENTRY_LIMIT']).nullable(),
  createdBy: z.uuid(),
  nextDueOn: z
    .string()
    .nullable()
    .describe('Nächster noch nicht gebuchter Termin, bei einer Pause der erste ausgelassene; leer nach dem Ende'),
})

const ofHousehold = z.object({ hid: z.uuid() })
const ofTemplate = ofHousehold.extend({ id })

/** Routes under /households/:hid, registered in households/scope.ts. */
export const recurringRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/recurring', { schema: { params: ofHousehold, response: { 200: z.array(template) } } }, async (req) =>
    withHousehold(deps, req.household, (tx) => listTemplates(tx)),
  )

  app.post(
    '/recurring',
    {
      schema: {
        params: ofHousehold,
        body: content.extend({ id, endOn: content.shape.endOn.default(null) }),
        response: { 200: template.describe('Bereits vorhanden'), 201: template },
      },
    },
    async (req, reply) => {
      const result = await withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        createTemplate(tx, me, req.body, deps.config, deps.now()),
      )
      return reply.status(result.created ? 201 : 200).send(result.template)
    },
  )

  app.patch(
    '/recurring/:id',
    {
      schema: {
        params: ofTemplate,
        body: content
          .partial()
          .extend({ resume: resume.optional().describe('Beendet in demselben Schritt auch die Pause: beides oder nichts') })
          .refine((changes) => Object.values(changes).some((value) => value !== undefined)),
        response: { 200: template },
      },
    },
    async (req) => {
      const { resume, ...changes } = req.body
      return withHousehold(deps, { ...req.household, lock: true }, async (tx, me) => {
        const updated = await updateTemplate(tx, me, req.params.id, changes, deps.config, deps.now())
        return resume ? resumeTemplate(tx, me, req.params.id, resume.skipMissed, deps.config, deps.now()) : updated
      })
    },
  )

  app.delete(
    '/recurring/:id',
    { schema: { params: ofTemplate, response: { 204: z.undefined().describe('Vorlage löschen') } } },
    async (req, reply) => {
      await withHousehold(deps, { ...req.household, lock: true }, (tx, me) => deleteTemplate(tx, me, req.params.id, deps.now()))
      return reply.status(204).send()
    },
  )

  app.post(
    '/recurring/:id/resume',
    {
      schema: {
        params: ofTemplate,
        body: resume.nullish(),
        response: { 200: template },
      },
    },
    async (req) =>
      withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        resumeTemplate(tx, me, req.params.id, req.body?.skipMissed ?? false, deps.config, deps.now()),
      ),
  )
}
