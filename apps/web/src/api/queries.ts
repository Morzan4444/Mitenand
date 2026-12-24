import { QueryCache, QueryClient, MutationCache, queryOptions } from '@tanstack/react-query'
import { ApiError, call, client, hasCode } from './client'
import type { paths } from './schema'

export type Json<Path extends keyof paths> = paths[Path] extends {
  get: { responses: { 200: { content: { 'application/json': infer T } } } }
}
  ? T
  : never

export type User = Json<'/api/v1/me'>
export type Household = Json<'/api/v1/households'>[number]
export type Member = Json<'/api/v1/households/{hid}/members'>[number]
export type Invite = Json<'/api/v1/households/{hid}/invites'>[number]

/** The signed-in person, or null. */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async (): Promise<User | null> => {
    try {
      return await call(client.GET('/api/v1/me'))
    } catch (error) {
      if (hasCode(error, 'UNAUTHENTICATED')) return null
      throw error
    }
  },
})

export const householdsQuery = queryOptions({
  queryKey: ['households'],
  queryFn: () => call(client.GET('/api/v1/households')),
})

export const inviteQuery = (code: string) =>
  queryOptions({
    queryKey: ['invite', code],
    queryFn: () => call(client.GET('/api/v1/invites/{code}', { params: { path: { code } } })),
  })

// Everything that belongs to one household has a key starting with ['household', hid].

export const membersQuery = (hid: string) =>
  queryOptions({
    queryKey: ['household', hid, 'members'],
    queryFn: () => call(client.GET('/api/v1/households/{hid}/members', { params: { path: { hid } } })),
  })

export const invitesQuery = (hid: string) =>
  queryOptions({
    queryKey: ['household', hid, 'invites'],
    queryFn: () => call(client.GET('/api/v1/households/{hid}/invites', { params: { path: { hid } } })),
  })

export function createQueryClient(): QueryClient {
  // Any request can reveal that the session has ended. The app then shows the login page.
  const onError = (error: unknown) => {
    if (hasCode(error, 'UNAUTHENTICATED')) queryClient.setQueryData(meQuery.queryKey, null)
  }
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        // Report a missing connection instead of waiting for it silently.
        networkMode: 'always',
        staleTime: 10_000,
        retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status > 0 && error.status < 500),
      },
      mutations: { networkMode: 'always' },
    },
  })
  return queryClient
}

/** Takes over a new session and forgets what the previous person has loaded. */
export function signIn(queryClient: QueryClient, user: User): void {
  queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'me' })
  queryClient.setQueryData(meQuery.queryKey, user)
}

/** Adds a household that was created, joined or changed, so that its page can open at once. */
export function storeHousehold(queryClient: QueryClient, household: Household): void {
  queryClient.setQueryData(householdsQuery.queryKey, (list) => {
    if (!list) return undefined
    const known = list.some(({ id }) => id === household.id)
    return known ? list.map((h) => (h.id === household.id ? household : h)) : [...list, household]
  })
}
