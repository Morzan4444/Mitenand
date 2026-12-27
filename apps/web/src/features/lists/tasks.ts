import type { ListedTask } from '../../api/lists'
import type { Member } from '../../api/queries'
import { formatDay, t } from '../../i18n/de'
import type { People } from '../money/people'

const HOME_DAYS = 7
const HOME_COUNT = 5

function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + count)
  return date.toISOString().slice(0, 10)
}

export function dueLabel(dueOn: string, today: string): { text: string; overdue: boolean } {
  if (dueOn < today) return { text: t('tasks.due.overdue', { date: formatDay(dueOn) }), overdue: true }
  if (dueOn === today) return { text: t('tasks.due.today'), overdue: false }
  if (dueOn === addDays(today, 1)) return { text: t('tasks.due.tomorrow'), overdue: false }
  return { text: formatDay(dueOn), overdue: false }
}

/**
 * The server keeps the assignment to somebody who moved out; here such a task belongs to nobody.
 * Whoever is not in the list has just moved in, and the list is about to be loaded again.
 */
export const hasMovedOut = (id: string, members: Member[]) =>
  members.some((member) => member.id === id && member.status !== 'active')

/** What this person should think of soon: own tasks and those of nobody, in the order given. */
export function tasksForHome(tasks: ListedTask[], me: string, members: Member[], today: string): ListedTask[] {
  const last = addDays(today, HOME_DAYS)
  return tasks
    .filter(({ assigneeId }) => assigneeId === null || assigneeId === me || hasMovedOut(assigneeId, members))
    .filter(({ dueOn }) => dueOn !== null && dueOn <= last)
    .slice(0, HOME_COUNT)
}

export function assigneeLabel(id: string | null, members: Member[], people: People): string {
  if (id === null) return t('tasks.nobody')
  if (people.isMe(id)) return t('tasks.you')
  return hasMovedOut(id, members) ? t('tasks.vacant', { name: people.name(id) }) : people.name(id)
}

/** Like the server: the earliest due date first, then those without one, each in the order of creation. */
export function inOrder(a: ListedTask, b: ListedTask): number {
  const key = ({ dueOn, createdAt, id }: ListedTask) => [dueOn ?? '~', createdAt, id].join(' ')
  return key(a) < key(b) ? -1 : 1
}
