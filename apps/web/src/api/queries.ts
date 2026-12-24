import { focusManager, QueryCache, QueryClient, MutationCache, queryOptions } from '@tanstack/react-query'
import { ApiError, call, client, hasCode } from './client'
import { onChangeInOtherWindow, tellOtherWindows } from './otherWindows'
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
  // A second line of defence: windows tell each other about a new session, see otherWindows.ts.
  refetchOnWindowFocus: 'always',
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

/** Only the people who run the server get an answer; for everybody else the page does not exist. */
export const operatorQuery = queryOptions({
  queryKey: ['operator'],
  queryFn: () => call(client.GET('/api/v1/operator/stats')),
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
    if (hasCode(error, 'UNAUTHENTICATED')) storeMe(queryClient, null)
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
  forgetOnUserChange(queryClient)
  onChangeInOtherWindow(() => {
    queryClient.removeQueries({ predicate: isNotMe })
    // Without `me`, no screen of the previous person stays, and with it no button to press.
    void queryClient.resetQueries(meQuery)
  })
  return queryClient
}

// By itself, TanStack Query only notices when a window becomes visible, not when somebody turns to
// one that was visible all along.
focusManager.setEventListener((onFocus) => {
  const listener = () => onFocus()
  window.addEventListener('visibilitychange', listener)
  window.addEventListener('focus', listener)
  return () => {
    window.removeEventListener('visibilitychange', listener)
    window.removeEventListener('focus', listener)
  }
})

const isNotMe = ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[0] !== 'me'

/**
 * Everything in the cache belongs to the person who is signed in. This is the only place that has
 * to know: it covers signing in and out, the end of a session, and a change in another tab.
 */
function forgetOnUserChange(queryClient: QueryClient): void {
  let userId: string | null | undefined
  queryClient.getQueryCache().subscribe(({ query }) => {
    if (isNotMe(query)) return
    const user = query.state.data as User | null | undefined
    if (user === undefined) return
    const id = user?.id ?? null
    const changed = userId !== undefined && id !== userId
    userId = id
    if (changed) queryClient.removeQueries({ predicate: isNotMe })
  })
}

/** Takes over a new session. */
export const signIn = (queryClient: QueryClient, user: User) => setMe(queryClient, user)

/** For when the server has ended the session. */
export const signOut = (queryClient: QueryClient) => setMe(queryClient, null)

async function setMe(queryClient: QueryClient, user: User | null): Promise<void> {
  // An answer that is still on its way belongs to the previous session.
  await queryClient.cancelQueries(meQuery)
  storeMe(queryClient, user)
}

/** Only for a change that this window has caused or found out first; answers to `me` do not count. */
function storeMe(queryClient: QueryClient, user: User | null): void {
  const previous = queryClient.getQueryData(meQuery.queryKey)
  queryClient.setQueryData(meQuery.queryKey, user)
  if (previous === undefined || previous?.id !== user?.id) tellOtherWindows()
}

/** Adds a household that was created, joined or changed, so that its page can open at once. */
export function storeHousehold(queryClient: QueryClient, household: Household): void {
  queryClient.setQueryData(householdsQuery.queryKey, (list) => {
    if (!list) return undefined
    const known = list.some(({ id }) => id === household.id)
    return known ? list.map((h) => (h.id === household.id ? household : h)) : [...list, household]
  })
}
