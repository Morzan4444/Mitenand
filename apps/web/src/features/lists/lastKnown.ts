import { hashKey, useQueryClient, type Query, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { ApiError, hasCode, isUnreachable } from '../../api/client'
import { shoppingQuery, type ListItem } from '../../api/lists'
import { onSignOutInOtherWindow, sessionMark, tellSignedOut, type SignOut } from '../../api/otherWindows'
import { householdsQuery, meQuery, onUserChange, refreshSoon, type Household, type User } from '../../api/queries'
import { DeviceStore, type KnownHousehold } from './deviceStore'

/** With poor reception, a request can hang for a long time. */
const PATIENCE_MS = 3000

/**
 * Connects the store of this device with the server: stores what is needed to open the shopping list
 * without a connection, and removes it as soon as the person may no longer see it.
 *
 * What stands in for a missing answer never goes into the query cache. Only the screens that ask for
 * it here get it, so that no other page takes a reduced or old household for a real one.
 */
export class LastKnown {
  readonly store: DeviceStore
  readonly #queryClient: QueryClient
  /** By the hash of the query for which they stand in. */
  readonly #standIns = new Map<string, unknown>()
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Whether the server has said who is signed in. */
  #isConfirmed = false
  /** Of which households something was stored when the list of households was last asked for ... */
  #storedWhenAsked = new Set<string>()
  /** ... and when the one in the cache was. */
  #storedBeforeAnswer = new Set<string>()

  constructor(queryClient: QueryClient) {
    this.#queryClient = queryClient
    this.store = new DeviceStore((hid) => this.#takeOver(hid))
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return
      const { query, action } = event
      if (action.type === 'success') this.#onAnswer(query, action.manual === true)
      else if (action.type === 'fetch') this.#onRequest(query)
      else if (action.type === 'failed' || action.type === 'error') this.#onFailure(query, action.error)
    })
    onUserChange(queryClient, (change) => this.#leave(change))
    onSignOutInOtherWindow(this.onSignedOutElsewhere)
    window.addEventListener('online', () => this.reload())
    const me = queryClient.getQueryData(meQuery.queryKey)
    if (me !== undefined) this.#onMe(me)
  }

  readonly me = () => this.#standIns.get(hashKey(meQuery.queryKey)) as Pick<User, 'id'> | undefined
  readonly households = () => this.#standIns.get(hashKey(householdsQuery.queryKey)) as KnownHousehold[] | undefined
  readonly items = (hid: string) => this.#standIns.get(hashKey(shoppingQuery(hid).queryKey)) as ListItem[] | undefined

  /** After this person has signed out. Reaches the other windows as well. */
  forgetAll(user: string): void {
    this.#standIns.clear()
    this.#isConfirmed = false
    this.store.clear()
    tellSignedOut({ user, at: Date.now() })
  }
  readonly onSignedOutElsewhere = ({ user, at }: SignOut): void => this.store.signedOut(user, at)

  /** The person no longer lives there, or the household no longer exists. */
  loseHousehold(hid: string): void {
    this.#dropHousehold(hid)
    void this.#queryClient.invalidateQueries({ queryKey: householdsQuery.queryKey })
  }

  #dropHousehold(hid: string): void {
    const { queryKey } = shoppingQuery(hid)
    this.#standIns.delete(hashKey(queryKey))
    this.store.dropHousehold(hid)
    void this.#queryClient.cancelQueries({ queryKey })
    this.#queryClient.removeQueries({ queryKey, type: 'inactive' })
    // While a page shows it, removing the query would make the page ask again and again.
    const error = new ApiError(404, 'NOT_FOUND')
    this.#queryClient.getQueryCache().find({ queryKey })?.setState({ data: undefined, status: 'error', error })
  }

  /** The server has confirmed a change; until the list is loaded again, so that nothing jumps back. */
  changeItems(hid: string, change: (items: ListItem[]) => ListItem[]): void {
    const key = shoppingQuery(hid).queryKey
    if (this.#queryClient.getQueryData(key)) {
      this.#queryClient.setQueryData(key, (items) => items && change(items))
      return
    }
    const items = this.store.items(hid)
    if (items) this.store.setItems(hid, change(items))
    const standIn = this.items(hid)
    if (standIn) this.#standIns.set(hashKey(key), change(standIn))
    this.store.changed()
  }

  /** Asks again for everything for which something stands in: there seems to be a connection. */
  reload(): void {
    const predicate = ({ queryHash, state }: Query) => this.#standIns.has(queryHash) && state.data === undefined
    if (this.#standIns.size > 0) {
      void this.#queryClient.refetchQueries({ type: 'active', predicate }, { cancelRefetch: false })
    }
  }

  #onRequest(query: Query): void {
    if (query.queryKey[0] === 'households') this.#storedWhenAsked = this.store.householdIds()
    if (query.state.data !== undefined || !isKept(query)) return
    const { queryHash } = query
    // Nobody has to wait for each of them in turn.
    if (this.#standIns.size > 0) return this.#standIn(query)
    clearTimeout(this.#timers.get(queryHash))
    this.#timers.set(queryHash, setTimeout(() => {
      if (query.state.data === undefined && query.state.fetchStatus === 'fetching') this.#standIn(query)
    }, PATIENCE_MS))
  }

  #onFailure(query: Query, error: unknown): void {
    if (!isKept(query)) return
    if (isUnreachable(error)) {
      if (query.state.data === undefined) this.#standIn(query)
      return
    }
    this.#standIns.delete(query.queryHash)
    const hid = hidOf(query)
    const isGone = hasCode(error, 'MOVED_OUT') || hasCode(error, 'NOT_FOUND')
    if (hid !== undefined && isGone) this.loseHousehold(hid)
    else this.store.changed()
  }

  #standIn(query: Query): void {
    if (this.#standIns.has(query.queryHash)) return
    const data = this.#stored(query)
    if (data === undefined) return
    this.#standIns.set(query.queryHash, data)
    this.store.changed()
    if (query.queryKey[0] !== 'me') return
    // Others may have failed before, when it was not known whose data to use.
    this.#queryClient.getQueryCache().findAll({ predicate: isKept }).forEach((other) => {
      if (other.state.data === undefined) this.#standIn(other)
    })
  }
  #stored(query: Query): unknown {
    const hid = hidOf(query)
    if (hid !== undefined) return this.store.items(hid)
    if (query.queryKey[0] === 'households') {
      const households = this.store.households()
      // Without any, there is nothing to open.
      return households?.length ? households : undefined
    }
    const id = this.store.lastUser()
    if (id === undefined) return undefined
    this.#isConfirmed = false
    this.store.assume(id)
    return { id }
  }

  /** `isManual`: not from the server, but known to this window by other means. */
  #onAnswer(query: Query, isManual: boolean): void {
    if (!isKept(query)) return
    clearTimeout(this.#timers.get(query.queryHash))
    const stoodIn = this.#standIns.delete(query.queryHash)
    const { data } = query.state
    const hid = hidOf(query)
    if (hid !== undefined) this.#onItems(hid, data as ListItem[])
    else if (query.queryKey[0] === 'me') this.#onMe(data as User | null)
    else {
      if (!isManual) this.#storedBeforeAnswer = this.#storedWhenAsked
      this.#onHouseholds(data as Household[], isManual)
    }
    if (stoodIn) {
      this.store.changed()
      this.reload()
    }
  }

  #onMe(me: User | null): void {
    if (!me) {
      sessionMark.remove()
      return this.#leave({ nobodyIsSignedIn: true })
    }
    // Nothing new. Another window may have signed out since, and what it has removed must not come back.
    if (this.#isConfirmed && this.store.user === me.id) return
    sessionMark.ensure()
    if (this.store.user !== me.id) this.#standIns.clear()
    this.#isConfirmed = true
    this.store.enter(me.id)
    // These may have arrived before.
    const households = this.#queryClient.getQueryData(householdsQuery.queryKey)
    if (households) this.#onHouseholds(households)
    for (const query of this.#queryClient.getQueryCache().findAll({ queryKey: ['household'] })) {
      const hid = hidOf(query)
      const isActive = !households || households.some(({ id, me }) => id === hid && me.status === 'active')
      if (hid !== undefined && isActive && query.state.data) this.#onItems(hid, query.state.data as ListItem[])
    }
  }
  // Before the server has said who is signed in, these may be the answers for somebody else.
  #onHouseholds(households: Household[], isManual = false): void {
    if (!this.#isConfirmed) return
    const active = households.filter(({ me }) => me.status === 'active')
    // The answer may be older than the joining of a household in another window. Only what was
    // already there when this window asked is gone if it is missing now.
    const isActive = (id: string) => active.some((household) => household.id === id)
    const isNamed = (id: string) => households.some((household) => household.id === id)
    const isGone = (id: string) =>
      !isActive(id) && (isManual ? isNamed(id) : this.#storedBeforeAnswer.has(id))
    const others = this.store.households()?.filter(({ id }) => !isActive(id) && !isGone(id)) ?? []
    this.store.setHouseholds([...active, ...others])
    for (const id of new Set([...this.store.householdIds(), ...households.map(({ id }) => id)])) {
      if (isGone(id)) this.#dropHousehold(id)
    }
  }
  #onItems(hid: string, items: ListItem[]): void {
    if (this.#isConfirmed) this.store.setItems(hid, items)
  }

  /** Another window has loaded the list or got a change through. */
  #takeOver(hid: string): void {
    const items = this.store.items(hid)
    if (!items) return
    const { queryKey } = shoppingQuery(hid)
    const state = this.#queryClient.getQueryState(queryKey)
    if (state?.data && state.fetchStatus === 'fetching') {
      // The answer on its way may be from before.
      void this.#queryClient.cancelQueries({ queryKey })
      refreshSoon(this.#queryClient, queryKey)
    }
    // It stays as old as it is, so that this window still loads it by itself.
    if (state?.data) this.#queryClient.setQueryData(queryKey, items, { updatedAt: state.dataUpdatedAt })
    else if (this.items(hid)) this.#standIns.set(hashKey(queryKey), items)
  }

  #leave(options?: Parameters<DeviceStore['leave']>[0]): void {
    this.#standIns.clear()
    this.#isConfirmed = false
    this.store.leave(options)
  }
}

const hidOf = ({ queryKey: [first, hid, name] }: Query) =>
  first === 'household' && name === 'shopping' ? (hid as string) : undefined
const isKept = (query: Query) =>
  query.queryKey[0] === 'me' || query.queryKey[0] === 'households' || hidOf(query) !== undefined

const instances = new WeakMap<QueryClient, LastKnown>()

/** The one of this window. */
export function lastKnown(queryClient: QueryClient): LastKnown {
  let instance = instances.get(queryClient)
  if (!instance) instances.set(queryClient, (instance = new LastKnown(queryClient)))
  return instance
}

export function useLastKnown(): LastKnown {
  const known = lastKnown(useQueryClient())
  useSyncExternalStore(known.store.subscribe, known.store.version)
  return known
}

/** The query, with what this device knows while there is no answer. */
export const orKnown = <T, S>(query: UseQueryResult<T>, standIn: S | undefined) =>
  (query.data === undefined && standIn !== undefined ? { ...query, data: standIn } : query) as UseQueryResult<T | S>
