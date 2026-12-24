import { infiniteQueryOptions, queryOptions, type QueryClient } from '@tanstack/react-query'
import { ApiError, call, client } from './client'
import { householdsQuery, membersQuery, type Json } from './queries'

export type Entry = Json<'/api/v1/households/{hid}/entries'>['entries'][number]
export type Balances = Json<'/api/v1/households/{hid}/balances'>
export type Transfer = Balances['suggestions'][number]
export type Change = Json<'/api/v1/households/{hid}/entries/{id}/history'>[number]
export type EntryContent = Change['before']
export type Settlement = Json<'/api/v1/households/{hid}/members/{mid}/settlement'>
export type Template = Json<'/api/v1/households/{hid}/recurring'>[number]

const key = (hid: string, ...parts: string[]) => ['household', hid, ...parts]

const loadPage = (hid: string, deleted: boolean, cursor?: string) =>
  call(
    client.GET('/api/v1/households/{hid}/entries', {
      params: { path: { hid }, query: { deleted: deleted ? 'true' : 'false', ...(cursor && { cursor }) } },
    }),
  )

export const entriesQuery = (hid: string, deleted = false) =>
  infiniteQueryOptions({
    queryKey: key(hid, 'entries', deleted ? 'deleted' : 'list'),
    queryFn: ({ pageParam }) => loadPage(hid, deleted, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    // An entry that moved between two pages while they were loaded must not appear twice.
    select: ({ pages }) => [...new Map(pages.flatMap(({ entries }) => entries).map((entry) => [entry.id, entry])).values()],
  })

/** The server has no route for a single entry, so this looks through the lists. */
export const entryQuery = (hid: string, id: string) =>
  queryOptions({
    queryKey: key(hid, 'entries', 'one', id),
    queryFn: async (): Promise<Entry> => {
      for (const deleted of [false, true]) {
        let cursor: string | undefined
        do {
          const { entries, nextCursor } = await loadPage(hid, deleted, cursor)
          const entry = entries.find((e) => e.id === id)
          if (entry) return entry
          cursor = nextCursor ?? undefined
        } while (cursor)
      }
      throw new ApiError(404, 'NOT_FOUND')
    },
  })

export const historyQuery = (hid: string, id: string) =>
  queryOptions({
    queryKey: key(hid, 'entries', 'history', id),
    queryFn: () => call(client.GET('/api/v1/households/{hid}/entries/{id}/history', { params: { path: { hid, id } } })),
  })

export const balancesQuery = (hid: string) =>
  queryOptions({
    queryKey: key(hid, 'balances'),
    queryFn: () => call(client.GET('/api/v1/households/{hid}/balances', { params: { path: { hid } } })),
  })

export const settlementQuery = (hid: string, mid: string) =>
  queryOptions({
    queryKey: key(hid, 'settlement', mid),
    queryFn: () =>
      call(client.GET('/api/v1/households/{hid}/members/{mid}/settlement', { params: { path: { hid, mid } } })),
  })

export const recurringQuery = (hid: string) =>
  queryOptions({
    queryKey: key(hid, 'recurring'),
    queryFn: () => call(client.GET('/api/v1/households/{hid}/recurring', { params: { path: { hid } } })),
  })

/**
 * Loads again what is on the screen and forgets the rest, so that no page opens with an old balance.
 */
async function changed(queryClient: QueryClient, ...keys: (readonly unknown[])[]): Promise<void> {
  await Promise.all(
    keys.map((queryKey) => {
      queryClient.removeQueries({ queryKey, type: 'inactive' })
      return queryClient.invalidateQueries({ queryKey })
    }),
  )
}

/** After every change to an entry. */
export const entriesChanged = (queryClient: QueryClient, hid: string) =>
  changed(queryClient, key(hid, 'entries'), key(hid, 'balances'), key(hid, 'settlement'))

/** After adding or deleting a photo. */
export const photosChanged = (queryClient: QueryClient, hid: string) =>
  changed(queryClient, key(hid, 'entries'), key(hid, 'settlement'))

/** After every change to a recurring expense, which can book missed dates at once. */
export const recurringChanged = (queryClient: QueryClient, hid: string) =>
  Promise.all([changed(queryClient, key(hid, 'recurring')), entriesChanged(queryClient, hid)])

/** After setting or withdrawing an exit and after closing a settlement. The own status is part of the households. */
export const exitChanged = (queryClient: QueryClient, hid: string) =>
  changed(
    queryClient,
    membersQuery(hid).queryKey,
    key(hid, 'balances'),
    key(hid, 'settlement'),
    key(hid, 'recurring'),
    // A closed settlement can book open dates first.
    key(hid, 'entries'),
    householdsQuery.queryKey,
  )
