import { queryOptions } from '@tanstack/react-query'
import { call, client } from './client'
import type { Json } from './queries'

export type ShoppingItem = Json<'/api/v1/households/{hid}/shopping'>['items'][number]
/** What the screens use of an item, and all that a device may store of it. */
export type ListItem = Pick<ShoppingItem, 'id' | 'name' | 'quantity' | 'createdAt' | 'checkedAt'>
export type Task = Json<'/api/v1/households/{hid}/tasks'>['tasks'][number]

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
