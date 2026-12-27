import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { tasksQuery, type ListedTask } from '../../api/lists'
import { membersQuery } from '../../api/queries'

/** The open tasks and the people they belong to. */
export function useTasks(hid: string) {
  const tasks = useQuery(tasksQuery(hid))
  return { tasks, members: useAssignees(hid, tasks.data) }
}

/** The members, among them everybody to whom one of these tasks belongs. */
export function useAssignees(hid: string, tasks: Pick<ListedTask, 'assigneeId'>[] | undefined) {
  const queryClient = useQueryClient()
  const members = useQuery(membersQuery(hid))
  // Tasks are kept up to date, members are not: somebody may have moved in since.
  const known = new Set(members.data?.map(({ id }) => id))
  const strangers = members.data && tasks?.map(({ assigneeId }) => assigneeId).filter((id) => id && !known.has(id))
  const missing = [...new Set(strangers)].sort().join()
  useEffect(() => {
    if (missing) void queryClient.invalidateQueries({ queryKey: membersQuery(hid).queryKey })
  }, [missing, hid, queryClient])
  return members
}
