import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { call, client } from './client'
import { withDistinctNames } from './names'
import { householdsQuery, membersQuery, type Json } from './queries'

export type Entry = Json<'/api/v1/households/{hid}/entries'>['entries'][number]
export type Balances = Json<'/api/v1/households/{hid}/balances'>
export type Transfer = Balances['suggestions'][number]
export type Change = Json<'/api/v1/households/{hid}/entries/{id}/history'>[number]
export type EntryContent = Change['before']
export type Settlement = Json<'/api/v1/households/{hid}/members/{mid}/settlement'>
export type Template = Json<'/api/v1/households/{hid}/recurring'>[number]

const key = (hid: string, ...parts: string[]) => ['household', hid, ...parts]

/** An entry that moved between two pages while they were loaded must not appear twice. */
const entriesOf = <E extends { id: string }>(pages: { entries: E[] }[]): E[] => [
  ...new Map(pages.flatMap(({ entries }) => entries).map((entry) => [entry.id, entry])).values(),
]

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
    select: ({ pages }) => entriesOf(pages),
  })

/** One entry, deleted or not. */
export const entryQuery = (hid: string, id: string) =>
  queryOptions({
    queryKey: key(hid, 'entries', 'one', id),
    queryFn: () => call(client.GET('/api/v1/households/{hid}/entries/{id}', { params: { path: { hid, id } } })),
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

/** The entries come in pages; everything else is about all of them, whichever page it is from. */
export const settlementQuery = (hid: string, mid: string) =>
  infiniteQueryOptions({
    queryKey: key(hid, 'settlement', mid),
    queryFn: ({ pageParam: cursor }) => {
      const params = { path: { hid, mid }, query: { ...(cursor && { cursor }) } }
      return call(client.GET('/api/v1/households/{hid}/members/{mid}/settlement', { params }))
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    select: ({ pages }): Settlement => {
      const last = pages.at(-1)!
      return { ...last, entries: entriesOf(pages), members: withDistinctNames(last.members, ({ stay }) => stay) }
    },
  })

export const recurringQuery = (hid: string) =>
  queryOptions({
    queryKey: key(hid, 'recurring'),
    queryFn: () => call(client.GET('/api/v1/households/{hid}/recurring', { params: { path: { hid } } })),
  })

// What a write affects, for `meta.affects` of its mutation. See createQueryClient for the rule.

/** Every change to an entry. */
export const entryKeys = (hid: string) => [key(hid, 'entries'), key(hid, 'balances'), key(hid, 'settlement')]

/** Adding or deleting a photo. */
export const photoKeys = (hid: string) => [key(hid, 'entries'), key(hid, 'settlement')]

/** Every change to a recurring expense, which can book missed dates at once. */
export const recurringKeys = (hid: string) => [key(hid, 'recurring'), ...entryKeys(hid)]

/**
 * Setting or withdrawing an exit and closing a settlement. The own status is part of the
 * households, and a closed settlement can book open dates first.
 */
export const exitKeys = (hid: string) => [membersQuery(hid).queryKey, ...recurringKeys(hid), householdsQuery.queryKey]
