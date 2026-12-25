import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { call, client, hasCode } from '../../api/client'
import { doneTasksQuery, tasksQuery, type Task } from '../../api/lists'
import { changedNothing, refreshSoon } from '../../api/queries'
import { inOrder } from './tasks'

/** Puts a task where it belongs now, or takes it away if there is none, until the lists are loaded again. */
export async function storeTask(queryClient: QueryClient, hid: string, id: string, task: Task | null): Promise<void> {
  const { queryKey } = tasksQuery(hid)
  // An answer that is still on its way may be from before.
  await queryClient.cancelQueries({ queryKey })
  const others = (list: Task[]) => list.filter((other) => other.id !== id)
  queryClient.setQueryData(queryKey, (list) =>
    list && (task && !task.doneAt ? [...others(list), task].sort(inOrder) : others(list)),
  )
  queryClient.setQueryData(doneTasksQuery(hid).queryKey, (data) =>
    data && {
      ...data,
      pages: data.pages.map((page, index) => ({
        ...page,
        tasks: [...(index === 0 && task?.doneAt ? [task] : []), ...others(page.tasks)],
      })),
    },
  )
}

/**
 * A write to one task. `write` returns the task as it is stored now, null if it is gone, or
 * undefined if nothing was sent.
 */
export function useTaskWrite<Variables = void>(
  hid: string,
  id: string,
  write: (variables: Variables) => Promise<Task | null | undefined>,
  onStored?: () => unknown,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: write,
    // Loaded again below, together with the message about the own change.
    meta: { affects: [] },
    onSuccess: async (task) => {
      if (task !== undefined) await storeTask(queryClient, hid, id, task)
      return onStored?.()
    },
    onSettled: (_data, error) => {
      if (!error || !changedNothing(error)) refreshSoon(queryClient, tasksQuery(hid).queryKey)
    },
  })
}

export async function deleteTask(hid: string, id: string): Promise<null> {
  try {
    await call(client.DELETE('/api/v1/households/{hid}/tasks/{id}', { params: { path: { hid, id } } }))
  } catch (error) {
    // Already gone, perhaps through an earlier attempt whose answer got lost.
    if (!hasCode(error, 'NOT_FOUND')) throw error
  }
  return null
}
