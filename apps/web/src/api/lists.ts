import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { call, client, hasCode } from './client'
import type { Json } from './queries'

export type ShoppingItem = Json<'/api/v1/households/{hid}/shopping'>['items'][number]
/** What the screens use of an item, and all that a device may store of it. */
export type ListItem = Pick<ShoppingItem, 'id' | 'name' | 'quantity' | 'createdAt' | 'checkedAt'>
/** As the lists show it, without the note. */
export type ListedTask = Json<'/api/v1/households/{hid}/tasks'>['tasks'][number]
export type Task = Json<'/api/v1/households/{hid}/tasks/{id}'>

/** What is on the shopping list, checked or not. Screens use `useShopping`, which knows more. */
export const shoppingQuery = (hid: string) =>
  queryOptions({
    queryKey: ['household', hid, 'shopping'],
    queryFn: async (): Promise<ListItem[]> => {
      const { items } = await call(client.GET('/api/v1/households/{hid}/shopping', { params: { path: { hid } } }))
      return items
    },
  })

/** The open tasks. */
export const tasksQuery = (hid: string) =>
  queryOptions({
    queryKey: ['household', hid, 'tasks'],
    queryFn: async () => {
      const { tasks } = await call(client.GET('/api/v1/households/{hid}/tasks', { params: { path: { hid } } }))
      return tasks
    },
  })

/** The done tasks, the latest first, in pages. The key lies below the one of the open tasks, so both are loaded again together. */
export const doneTasksQuery = (hid: string) =>
  infiniteQueryOptions({
    queryKey: [...tasksQuery(hid).queryKey, 'done'],
    queryFn: ({ pageParam: cursor }) => loadDoneTasks(hid, cursor),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    // A task that moved between two pages while they were loaded must not appear twice.
    select: ({ pages }) => [...new Map(pages.flatMap(({ tasks }) => tasks).map((task) => [task.id, task])).values()],
  })

const loadDoneTasks = (hid: string, cursor?: string) =>
  call(
    client.GET('/api/v1/households/{hid}/tasks/done', { params: { path: { hid }, query: { ...(cursor && { cursor }) } } }),
  )

/** One task with its note, open or done; null if it was deleted. Also loaded again together with the lists. */
export const taskQuery = (hid: string, id: string) =>
  queryOptions({ queryKey: [...tasksQuery(hid).queryKey, 'one', id], queryFn: () => loadTask(hid, id) })

export async function loadTask(hid: string, id: string): Promise<Task | null> {
  try {
    return await call(client.GET('/api/v1/households/{hid}/tasks/{id}', { params: { path: { hid, id } } }))
  } catch (error) {
    if (hasCode(error, 'NOT_FOUND')) return null
    throw error
  }
}
