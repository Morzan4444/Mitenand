import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { call, client, hasCode } from '../../api/client'
import { doneTasksQuery, taskQuery, tasksQuery, type ListedTask, type Task } from '../../api/lists'
import { changedNothing, membersQuery, refreshSoon } from '../../api/queries'
import { inOrder } from './tasks'

/** Puts a task where it belongs now, or takes it away if there is none, until the lists are loaded again. */
export async function storeTask(queryClient: QueryClient, hid: string, id: string, task: Task | null): Promise<void> {
  const { queryKey } = tasksQuery(hid)
  // An answer that is still on its way may be from before.
  await queryClient.cancelQueries({ queryKey })
  // Only what the lists would contain: they are kept for longer than a page is open.
  const listed = task && withoutNote(task)
  const others = (list: ListedTask[]) => list.filter((other) => other.id !== id)
  queryClient.setQueryData(queryKey, (list) =>
    list && (listed && !listed.doneAt ? [...others(list), listed].sort(inOrder) : others(list)),
  )
  queryClient.setQueryData(taskQuery(hid, id).queryKey, task)
  queryClient.setQueryData(doneTasksQuery(hid).queryKey, (data) =>
    data && {
      ...data,
      pages: data.pages.map((page, index) => ({
        ...page,
        tasks: [...(index === 0 && listed?.doneAt ? [listed] : []), ...others(page.tasks)],
      })),
    },
  )
}

const withoutNote = ({ note: _, ...listed }: Task): ListedTask => listed

/**
 * A write to one task. `write` returns the task as it is stored now, null if it is gone, or
 * undefined if nothing was sent. The result is always stored, also when the screen was left; what
 * only the screen should do afterwards belongs into the options of `mutate`.
 */
export function useTaskWrite<Variables = void>(
  hid: string,
  id: string,
  write: (variables: Variables) => Promise<Task | null | undefined>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: write,
    // Loaded again below, together with the message about the own change.
    meta: { affects: [] },
    onSuccess: async (task) => {
      if (task !== undefined) await storeTask(queryClient, hid, id, task)
    },
    onSettled: (_data, error) => {
      // This window did not know yet that somebody moved out.
      if (hasCode(error, 'ASSIGNEE_NOT_ACTIVE')) {
        void queryClient.invalidateQueries({ queryKey: membersQuery(hid).queryKey })
      }
      if (!error || !changedNothing(error)) refreshSoon(queryClient, tasksQuery(hid).queryKey, { isOwn: true })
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
