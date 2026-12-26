import {
  CancelledError,
  focusManager,
  hashKey,
  MutationCache,
  QueryCache,
  QueryClient,
  queryOptions,
  type FetchQueryOptions,
  type Query,
  type QueryKey,
} from '@tanstack/react-query'
import { ApiError, call, client, hasCode, showUser } from './client'
import { withDistinctNames } from './names'
import { onChangeInOtherWindow, sessionMark, tellOtherWindows } from './otherWindows'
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
    for (;;) {
      const session = sessionMark.get()
      const me = await askMe()
      // Otherwise somebody has signed in or out in the meantime, maybe in another window.
      if (sessionMark.get() === session) return me
    }
  },
})

async function askMe(): Promise<User | null> {
  try {
    return await call(client.GET('/api/v1/me'))
  } catch (error) {
    if (hasCode(error, 'UNAUTHENTICATED')) return null
    throw error
  }
}

export const householdsQuery = queryOptions({
  queryKey: ['households'],
  queryFn: () => call(client.GET('/api/v1/households')),
})

/** Links to texts about this server. They only change with its settings. */
export const siteQuery = queryOptions({
  queryKey: ['site'],
  queryFn: () => call(client.GET('/api/v1/site')),
  staleTime: Infinity,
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

// Everything that belongs to one household has a key starting with ['household', hid], also a write
// that has a key.

// Outside, so that the result is only made again with new data.
const distinctMembers = (members: Member[]) => withDistinctNames(members, (member) => member)

export const membersQuery = (hid: string) =>
  queryOptions({
    queryKey: ['household', hid, 'members'],
    queryFn: () => call(client.GET('/api/v1/households/{hid}/members', { params: { path: { hid } } })),
    select: distinctMembers,
  })

export const invitesQuery = (hid: string) =>
  queryOptions({
    queryKey: ['household', hid, 'invites'],
    queryFn: () => call(client.GET('/api/v1/households/{hid}/invites', { params: { path: { hid } } })),
  })

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: {
      /** The keys of the queries that this write can change; everything about the households by default. */
      affects?: readonly QueryKey[]
    }
  }
}
const HOUSEHOLDS: readonly QueryKey[] = [['households'], ['household']]

/**
 * After a refusal by this app, or for lack of permission, all is as it was. Loading again would even
 * take away the form that shows the reason, for example from somebody who is no longer an admin.
 */
export const changedNothing = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 0
    ? error.code !== 'NETWORK_ERROR'
    : [401, 403, 429].includes(error.status) || error.code === 'OTHER_USER')

/** What `fetchForWrite` is loading must not be taken away, or the write would fail. */
const isNotForWrite = ({ meta, state }: Query) => !(meta?.forWrite && state.fetchStatus === 'fetching')

/**
 * Loads again what is on the screen and forgets the rest, so that no page opens with an old balance.
 */
function refresh(queryClient: QueryClient, affects: readonly QueryKey[] = HOUSEHOLDS): void {
  for (const queryKey of affects) {
    // The list of households stays: every page needs it to open.
    if (queryKey[0] === 'household') {
      queryClient.removeQueries({ queryKey, type: 'inactive', predicate: isNotForWrite })
    }
    void queryClient.invalidateQueries({ queryKey })
  }
}

const PAUSE_MS = 300
/** An answer that takes longer may never come and must not hold back what is asked for later. */
const MAX_WAIT_MS = 10_000
/** What is to be loaded again, and whether it has changed once more since loading began. */
const refreshing = new WeakMap<QueryClient, Map<string, { again: boolean }>>()

/**
 * For changes that come in quick succession: gathers them for a moment and never loads the same
 * thing twice at a time. Loads only what is on the screen, by the same rule as after a write.
 */
export function refreshSoon(queryClient: QueryClient, queryKey: QueryKey): void {
  const running = refreshing.get(queryClient) ?? new Map<string, { again: boolean }>()
  refreshing.set(queryClient, running)
  const key = hashKey(queryKey)
  const current = running.get(key)
  if (current) {
    current.again = true
    return
  }
  const state = { again: true }
  running.set(key, state)
  void (async () => {
    while (state.again) {
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS))
      state.again = false
      // An answer that is still on its way may be from before. The very first one would not be replaced.
      await queryClient.cancelQueries({ queryKey, predicate: isNotForWrite })
      refresh(queryClient, [queryKey])
      await atMost(MAX_WAIT_MS, refreshed(queryClient, queryKey))
    }
    running.delete(key)
  })()
}

async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, ms)))])
  clearTimeout(timer)
}

/**
 * For what a write has to load while it is running. Unlike a page that was left, it still waits for
 * the answer, so that no refresh may take the request away. A new person still ends it. What a page
 * is just loading does not count: a refresh could end that, and it may be from before a change.
 */
export async function fetchForWrite<T, K extends QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<T, Error, T, K>,
): Promise<T> {
  await queryClient.cancelQueries({ queryKey: options.queryKey, exact: true, predicate: isNotForWrite })
  const answers = () => queryClient.getQueryState(options.queryKey)?.dataUpdateCount
  const before = answers()
  try {
    const data = await queryClient.fetchQuery({ ...options, staleTime: 0, meta: { forWrite: true } })
    // When a load is cancelled, TanStack Query passes off what was there before as its result.
    if (before !== undefined && answers() === before) throw new CancelledError()
    return data
  } finally {
    // It may be from before another write, so no page may open with it.
    queryClient.removeQueries({ queryKey: options.queryKey, exact: true, type: 'inactive' })
  }
}

/** Waits until what a finished write affects and what is on the screen has been loaded again. */
export const refreshed = (queryClient: QueryClient, ...keys: QueryKey[]) =>
  Promise.all(
    keys.map((queryKey) => queryClient.refetchQueries({ queryKey, type: 'active' }, { cancelRefetch: false })),
  )

export function createQueryClient(): QueryClient {
  // Any request can reveal that the session has ended. The app then shows the login page.
  const onError = (error: unknown) => {
    if (hasCode(error, 'UNAUTHENTICATED')) storeMe(queryClient, null)
  }
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    // The one rule for all writes. It also covers those that failed: the answer may have got lost
    // after everything was stored, or the server knows a newer state than this window.
    mutationCache: new MutationCache({
      onSuccess: (_data, _variables, _result, { meta }) => refresh(queryClient, meta?.affects),
      onError: (error, _variables, _result, { meta }) => {
        onError(error)
        if (hasCode(error, 'OTHER_USER')) startOver(queryClient)
        if (!changedNothing(error)) refresh(queryClient, meta?.affects)
      },
    }),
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
  onChangeInOtherWindow(() => startOver(queryClient, { byOtherWindow: true }))
  return queryClient
}

/** The session belongs to somebody else now. */
function startOver(queryClient: QueryClient, change?: UserChange): void {
  forget(queryClient, change)
  // Without `me`, no screen of the previous person stays, and with it no button to press.
  void queryClient.resetQueries(meQuery)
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
    showUser(id)
    if (changed) forget(queryClient)
  })
}

interface UserChange {
  /** That window has already taken care of what is stored on the device. */
  byOtherWindow: boolean
}
type Forgetter = (change?: UserChange) => void
const forgetters = new WeakMap<QueryClient, Forgetter[]>()

/** For what belongs to the signed-in person but is not in the cache. */
export const onUserChange = (queryClient: QueryClient, listener: Forgetter) =>
  void forgetters.set(queryClient, [...(forgetters.get(queryClient) ?? []), listener])

function forget(queryClient: QueryClient, change?: UserChange): void {
  queryClient.removeQueries({ predicate: isNotMe })
  // Those that still wait for their turn would run in the name of the next person.
  const mutations = queryClient.getMutationCache()
  mutations.findAll({ mutationKey: ['household'] }).forEach((mutation) => mutations.remove(mutation))
  forgetters.get(queryClient)?.forEach((listener) => listener(change))
}

/** Takes over a new session. */
export const signIn = (queryClient: QueryClient, user: User) => setMe(queryClient, user)

/** For when the server has ended the session. */
export const signOut = (queryClient: QueryClient) => setMe(queryClient, null)

async function setMe(queryClient: QueryClient, user: User | null): Promise<void> {
  // An answer that is still on its way belongs to the previous session.
  await queryClient.cancelQueries(meQuery)
  // First, so that no other window still acts on an older answer. Signing out removes it, see LastKnown.
  if (user) sessionMark.renew()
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
