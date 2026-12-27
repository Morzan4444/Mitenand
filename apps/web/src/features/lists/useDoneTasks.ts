import { useInfiniteQuery, type UseInfiniteQueryResult } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { doneTasksQuery, type ListedTask } from '../../api/lists'

/**
 * The done tasks. By itself, the query runs one request at a time and lets a new one replace the
 * other: a change by somebody else would swallow the wish for the next page, or the other way
 * round. So the wish is remembered and fulfilled as soon as nothing else is being loaded.
 */
export function useDoneTasks(hid: string): UseInfiniteQueryResult<ListedTask[]> {
  const query = useInfiniteQuery(doneTasksQuery(hid))
  const { data, hasNextPage, isFetching, isError, fetchNextPage } = query
  /** The number of tasks that was not enough. */
  const [exceeded, setExceeded] = useState<number>()
  const isWaiting = exceeded !== undefined && data !== undefined && data.length <= exceeded && hasNextPage
  useEffect(() => {
    if (isWaiting && !isFetching && !isError) void fetchNextPage()
  }, [isWaiting, isFetching, isError, fetchNextPage])
  return {
    ...query,
    isFetchingNextPage: isWaiting && !isError,
    fetchNextPage: (options) => {
      setExceeded(data?.length)
      // After a failure, only pressing again repeats it.
      return isError && !isFetching ? fetchNextPage(options) : Promise.resolve(query)
    },
  } as UseInfiniteQueryResult<ListedTask[]>
}
