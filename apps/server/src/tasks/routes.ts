import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { withHousehold } from '../households/access.js'
import { calendarDay, id, multilineText, readableText } from '../validation.js'
import { createTask, deleteTask, getTask, listDoneTasks, listOpenTasks, setTaskDone, updateTask, type DoneCursor } from './service.js'

const content = z.object({
  title: readableText.min(1),
  note: multilineText,
  assigneeId: id.nullable().describe('Wer zuständig ist'),
  dueOn: calendarDay.nullable(),
})
const { note, assigneeId, dueOn } = content.shape
const listedTask = z.object({
  id: z.uuid(),
  version: z.int(),
  title: z.string(),
  hasNote: z.boolean().describe('Die Notiz steht nur in der einzelnen Aufgabe'),
  assigneeId: z.uuid().nullable().describe('Kann inzwischen ausgezogen sein'),
  dueOn: z.string().nullable(),
  createdBy: z.uuid(),
  createdAt: z.date(),
  doneAt: z.date().nullable(),
  doneByName: z.string().nullable(),
})
const task = listedTask.extend({ note: z.string() })

const cursor = z
  .string()
  .transform((text) => text.split('_'))
  // PostgreSQL rejects the year 0.
  .pipe(z.tuple([z.iso.datetime().refine((at) => at >= '1900'), id]))
  .transform(([doneAt, taskId]): DoneCursor => ({ doneAt: new Date(doneAt), id: taskId }))
const formatCursor = (next: DoneCursor | null) => next && `${next.doneAt.toISOString()}_${next.id}`

const ofHousehold = z.object({ hid: z.uuid() })
const ofTask = ofHousehold.extend({ id })

/** Routes under /households/:hid, registered in households/scope.ts. */
export const taskRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get(
    '/tasks',
    {
      schema: {
        params: ofHousehold,
        response: { 200: z.object({ tasks: z.array(listedTask) }).describe('Alle offenen') },
      },
    },
    async (req) => ({ tasks: await withHousehold(deps, req.household, (tx) => listOpenTasks(tx)) }),
  )

  app.get(
    '/tasks/done',
    {
      schema: {
        params: ofHousehold,
        querystring: z.object({ cursor: cursor.optional() }),
        response: { 200: z.object({ tasks: z.array(listedTask), nextCursor: z.string().nullable() }) },
      },
    },
    async (req) => {
      const page = await withHousehold(deps, req.household, (tx) => listDoneTasks(tx, req.query.cursor))
      return { tasks: page.tasks, nextCursor: formatCursor(page.next) }
    },
  )

  app.get('/tasks/:id', { schema: { params: ofTask, response: { 200: task } } }, async (req) =>
    withHousehold(deps, req.household, (tx) => getTask(tx, req.params.id)),
  )

  app.post(
    '/tasks',
    {
      schema: {
        params: ofHousehold,
        body: content.extend({
          id,
          note: note.default(''),
          assigneeId: assigneeId.default(null),
          dueOn: dueOn.default(null),
        }),
        response: { 200: task.describe('Bereits vorhanden'), 201: task },
      },
    },
    async (req, reply) => {
      const result = await withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        createTask(tx, me, req.body, deps.config.LIMIT_TASKS_PER_HOUSEHOLD, deps.now()),
      )
      return reply.status(result.created ? 201 : 200).send(result.task)
    },
  )

  app.put(
    '/tasks/:id',
    { schema: { params: ofTask, body: content.extend({ version: z.int() }), response: { 200: task } } },
    async (req) =>
      withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        updateTask(tx, me, req.params.id, req.body, deps.now()),
      ),
  )

  app.put(
    '/tasks/:id/done',
    { schema: { params: ofTask, body: z.object({ done: z.boolean() }), response: { 200: task } } },
    async (req) =>
      withHousehold(deps, { ...req.household, lock: true }, (tx, me) =>
        setTaskDone(tx, me, req.params.id, req.body.done, deps.now()),
      ),
  )

  app.delete(
    '/tasks/:id',
    { schema: { params: ofTask, response: { 204: z.undefined().describe('Aufgabe löschen') } } },
    async (req, reply) => {
      await withHousehold(deps, { ...req.household, lock: true }, (tx, me) => deleteTask(tx, me, req.params.id, deps.now()))
      return reply.status(204).send()
    },
  )
}
