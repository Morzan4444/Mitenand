import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { tasksQuery } from '../../api/lists'
import { membersQuery } from '../../api/queries'

/** The open tasks and the people they belong to. */
export function useTasks(hid: string) {
  const queryClient = useQueryClient()
  const tasks = useQuery(tasksQuery(hid))
  const members = useQuery(membersQuery(hid))
  // Tasks are kept up to date, members are not: somebody may have moved in since.
  const known = new Set(members.data?.map(({ id }) => id))
  const strangers = members.data && tasks.data?.map(({ assigneeId }) => assigneeId).filter((id) => id && !known.has(id))
  const missing = [...new Set(strangers)].sort().join()
  useEffect(() => {
    if (missing) void queryClient.invalidateQueries({ queryKey: membersQuery(hid).queryKey })
  }, [missing, hid, queryClient])
  return { tasks, members }
}
