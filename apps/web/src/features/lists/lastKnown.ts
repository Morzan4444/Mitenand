import { hashKey, useQueryClient, type Query, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { ApiError, isUnreachable } from '../../api/client'
import { shoppingQuery, type ListItem } from '../../api/lists'
import { onSignOutInOtherWindow, tellSignedOut } from '../../api/otherWindows'
import { householdsQuery, meQuery, onUserChange, type Household, type User } from '../../api/queries'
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

  constructor(queryClient: QueryClient) {
    this.#queryClient = queryClient
    this.store = new DeviceStore((hid) => this.#takeOver(hid))
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return
      const { query, action } = event
      if (action.type === 'success') this.#onAnswer(query)
      else if (action.type === 'fetch') this.#onRequest(query)
      else if (action.type === 'failed' || action.type === 'error') this.#onFailure(query, action.error)
    })
    onUserChange(queryClient, () => this.#leave())
    onSignOutInOtherWindow(() => this.#clear())
    window.addEventListener('online', () => this.reload())
    const me = queryClient.getQueryData(meQuery.queryKey)
    if (me !== undefined) this.#onMe(me)
  }

  readonly me = () => this.#standIns.get(hashKey(meQuery.queryKey)) as Pick<User, 'id'> | undefined
  readonly households = () => this.#standIns.get(hashKey(householdsQuery.queryKey)) as KnownHousehold[] | undefined
  readonly items = (hid: string) => this.#standIns.get(hashKey(shoppingQuery(hid).queryKey)) as ListItem[] | undefined

  /** After signing out. Reaches the other windows as well. */
  forgetAll(): void {
    this.#clear()
    tellSignedOut()
  }

  /** The person no longer lives there, or the household no longer exists. */
  loseHousehold(hid: string): void {
    this.#standIns.delete(hashKey(shoppingQuery(hid).queryKey))
    this.store.dropHousehold(hid)
    void this.#queryClient.invalidateQueries({ queryKey: householdsQuery.queryKey })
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
    const isGone = error instanceof ApiError && ['MOVED_OUT', 'NOT_FOUND'].includes(error.code)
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

  #onAnswer(query: Query): void {
    if (!isKept(query)) return
    clearTimeout(this.#timers.get(query.queryHash))
    const stoodIn = this.#standIns.delete(query.queryHash)
    const { data } = query.state
    const hid = hidOf(query)
    if (hid !== undefined) this.#onItems(hid, data as ListItem[])
    else if (query.queryKey[0] === 'me') this.#onMe(data as User | null)
    else this.#onHouseholds(data as Household[])
    if (stoodIn) {
      this.store.changed()
      this.reload()
    }
  }

  #onMe(me: User | null): void {
    if (!me) return this.#leave({ nobodyIsSignedIn: true })
    if (this.store.user !== me.id) this.#standIns.clear()
    this.#isConfirmed = true
    this.store.enter(me.id)
    // They may have arrived before.
    const households = this.#queryClient.getQueryData(householdsQuery.queryKey)
    if (households) this.#onHouseholds(households)
    for (const query of this.#queryClient.getQueryCache().findAll({ queryKey: ['household'] })) {
      const hid = hidOf(query)
      if (hid !== undefined && query.state.data) this.#onItems(hid, query.state.data as ListItem[])
    }
  }
  // Before the server has said who is signed in, these may be the answers for somebody else.
  #onHouseholds(households: Household[]): void {
    if (!this.#isConfirmed) return
    const active = households.filter(({ me }) => me.status === 'active')
    this.store.setHouseholds(active)
    this.store.keepHouseholds(active.map(({ id }) => id))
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
    // It stays as old as it is, so that this window still loads it by itself.
    if (state?.data) this.#queryClient.setQueryData(queryKey, items, { updatedAt: state.dataUpdatedAt })
    else if (this.items(hid)) this.#standIns.set(hashKey(queryKey), items)
  }

  #leave(options?: { nobodyIsSignedIn: boolean }): void {
    this.#standIns.clear()
    this.#isConfirmed = false
    this.store.leave(options)
  }
  #clear(): void {
    this.#standIns.clear()
    this.#isConfirmed = false
    this.store.clear()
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
