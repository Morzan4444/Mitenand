import { and, asc, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Tx } from '../db/client.js'
import { memberships, taskRequests, tasks } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import { currentHousehold, memberStatus, type Household, type Membership } from '../households/access.js'
import { todayIn } from '../households/dates.js'
import { dropOldRequests } from '../households/requests.js'
import { lockForWriting } from '../ledger/rules.js'
import { announce } from '../live/bus.js'

// Everything here runs inside of withHousehold.

const PAGE_SIZE = 50
/** The open ones come all at once and are loaded again with every change, so this limit is fixed. */
const MAX_OPEN = 200

export interface TaskContent {
  title: string
  note: string
  assigneeId: string | null
  dueOn: string | null
}

/** The position after a done task, as it was when the page was read. */
export interface DoneCursor {
  doneAt: Date
  id: string
}

const { id, version, title, assigneeId, dueOn, createdBy, createdAt, doneAt } = tasks
const listed = {
  id,
  version,
  title,
  hasNote: sql<boolean>`${tasks.note} <> ''`,
  assigneeId,
  dueOn,
  createdBy,
  createdAt,
  doneAt,
  // The columns of tasks are written out, see sharesOfEntry in ledger/views.ts.
  doneByName: sql<string | null>`(
    select u.name from memberships m join users u on u.id = m.user_id
    where m.household_id = tasks.household_id and m.id = tasks.done_by)`,
}

/** The earliest due date first, then those without one, each in the order of creation. */
export const listOpenTasks = (tx: Tx) =>
  listTasks(tx, isNull(tasks.doneAt)).orderBy(
    sql`${tasks.dueOn} asc nulls last`,
    asc(tasks.createdAt),
    asc(tasks.id),
  )

/** The latest first. */
export async function listDoneTasks(tx: Tx, after: DoneCursor | undefined) {
  // Both values come from the cursor, because the task may have been opened again or deleted since.
  const older =
    after && sql`(${tasks.doneAt}, ${tasks.id}) < (${after.doneAt.toISOString()}::timestamptz, ${after.id}::uuid)`
  const rows = await listTasks(tx, and(isNotNull(tasks.doneAt), older))
    .orderBy(desc(tasks.doneAt), desc(tasks.id))
    .limit(PAGE_SIZE + 1)
  const page = rows.slice(0, PAGE_SIZE)
  const last = rows.length > PAGE_SIZE ? page.at(-1) : undefined
  return { tasks: page, next: last?.doneAt ? { doneAt: last.doneAt, id: last.id } : null }
}

/**
 * Repeating the call with the same id and content returns the existing task in its present state, or
 * 404 if it was deleted since. A `limit` of 0 is switched off.
 */
export async function createTask(
  tx: Tx,
  me: Membership,
  { id, title, note, assigneeId, dueOn }: TaskContent & { id: string },
  limit: number,
  now: Date,
) {
  const household = await lockForWriting(tx, me.id, now)
  const content = { title, note, assigneeId, dueOn }
  const contentHash = hashContent(content)
  const [request] = await tx
    .select()
    .from(taskRequests)
    .where(and(eq(taskRequests.householdId, currentHousehold), eq(taskRequests.id, id)))
  if (request) {
    if (request.contentHash !== contentHash) {
      throw new AppError(409, 'ID_IN_USE', 'Unter dieser ID gibt es bereits eine andere Aufgabe.')
    }
    return { task: await getTask(tx, id), created: false }
  }

  if (limit > 0 && (await tx.$count(tasks, eq(tasks.householdId, currentHousehold))) >= limit) {
    throw new AppError(409, 'TOO_MANY_TASKS', 'Diese WG hat zu viele Aufgaben. Lösche zuerst erledigte.')
  }
  await assertRoomForOpen(tx)
  if (assigneeId !== null) await assertActive(tx, household, assigneeId, now)
  await tx.insert(tasks).values({ ...content, id, householdId: household.id, createdBy: me.id, createdAt: now })
  await dropOldRequests(tx, taskRequests, tasks, limit)
  await tx.insert(taskRequests).values({ householdId: household.id, id, contentHash, createdAt: now })
  await announce(tx, 'tasks')
  return { task: await getTask(tx, id), created: true }
}

/**
 * Replaces the content. `version` is the one the change is based on; it does not matter if the task
 * already says the same, for example because the answer to the first attempt got lost.
 */
export async function updateTask(
  tx: Tx,
  me: Membership,
  id: string,
  { version, title, note, assigneeId, dueOn }: TaskContent & { version: number },
  now: Date,
) {
  const household = await lockForWriting(tx, me.id, now)
  const task = await getTask(tx, id)
  const before = { title: task.title, note: task.note, assigneeId: task.assigneeId, dueOn: task.dueOn }
  const after = { title, note, assigneeId, dueOn }
  if (isDeepStrictEqual(before, after)) return task
  if (task.version !== version) {
    const message = 'Jemand hat die Aufgabe inzwischen geändert. Schau sie dir nochmals an.'
    throw new AppError(409, 'TASK_CHANGED', message)
  }
  // Whoever moved out may stay assigned, so that the others can still change the rest.
  if (assigneeId !== null && assigneeId !== before.assigneeId) await assertActive(tx, household, assigneeId, now)
  await tx.update(tasks).set({ ...after, version: version + 1 }).where(isTask(id))
  await announce(tx, 'tasks')
  return getTask(tx, id)
}

/** Independent of the version. Whoever marked the task as done first stays the one who did. */
export async function setTaskDone(tx: Tx, me: Membership, id: string, done: boolean, now: Date) {
  await lockForWriting(tx, me.id, now)
  const task = await getTask(tx, id)
  if (done === (task.doneAt !== null)) return task
  if (!done) await assertRoomForOpen(tx)
  await tx
    .update(tasks)
    .set(done ? { doneAt: now, doneBy: me.id } : { doneAt: null, doneBy: null })
    .where(isTask(id))
  await announce(tx, 'tasks')
  return getTask(tx, id)
}

export async function deleteTask(tx: Tx, me: Membership, id: string, now: Date): Promise<void> {
  await lockForWriting(tx, me.id, now)
  const { rowCount } = await tx.delete(tasks).where(isTask(id))
  if (!rowCount) throw notFound()
  await announce(tx, 'tasks')
}

const hashContent = ({ title, note, assigneeId, dueOn }: TaskContent) =>
  createHash('sha256').update(JSON.stringify([title, note, assigneeId, dueOn])).digest('hex')

/** Needs the lock on the household to stay true. */
async function assertRoomForOpen(tx: Tx): Promise<void> {
  if ((await tx.$count(tasks, and(eq(tasks.householdId, currentHousehold), isNull(tasks.doneAt)))) < MAX_OPEN) return
  const message = `Diese WG hat schon ${MAX_OPEN} offene Aufgaben. Erledige oder lösche zuerst einige.`
  throw new AppError(409, 'TOO_MANY_OPEN_TASKS', message)
}

/** Needs the lock on the household to stay true. */
async function assertActive(tx: Tx, household: Household, memberId: string, now: Date): Promise<void> {
  const [member] = await tx
    .select()
    .from(memberships)
    .where(and(eq(memberships.householdId, currentHousehold), eq(memberships.id, memberId)))
  if (!member || memberStatus(member, todayIn(household.timezone, now)) !== 'active') {
    throw new AppError(400, 'ASSIGNEE_NOT_ACTIVE', 'Zuständig sein kann nur, wer in der WG wohnt.')
  }
}

const isTask = (id: string) => and(eq(tasks.householdId, currentHousehold), eq(tasks.id, id))

/** With the note. */
export async function getTask(tx: Tx, id: string) {
  const [task] = await tx.select({ ...listed, note: tasks.note }).from(tasks).where(isTask(id))
  if (!task) throw notFound()
  return task
}

/** Notes can be long, so that only the single task has one. */
const listTasks = (tx: Tx, condition: SQL | undefined) =>
  tx
    .select(listed)
    .from(tasks)
    .where(and(eq(tasks.householdId, currentHousehold), condition))
