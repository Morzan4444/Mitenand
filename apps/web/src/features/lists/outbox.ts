import type { QueryClient } from '@tanstack/react-query'
import { ApiError, call, client, hasCode, isUnreachable, newId } from '../../api/client'
import { shoppingQuery, type ListItem } from '../../api/lists'
import { refreshSoon } from '../../api/queries'
import type { DeviceStore, QueuedOperation } from './deviceStore'
import { lastKnown, type LastKnown } from './lastKnown'
import type { Change, Operation } from './overlay'
import { onlyOneWindow } from './sender'

const FIRST_RETRY = 5_000
const MAX_RETRY = 60_000
/** While another window is sending. */
const BUSY_RETRY = 1_000
/** An answer that takes longer may never come. */
const TIMEOUT = 20_000
/** From then on, the person should know that something is still waiting. */
const SLOW = 3_000
/** The server remembers removed items for 60 days; after that, a repeated change could bring one back. */
const MAX_AGE = 30 * 24 * 60 * 60 * 1000
/** The server takes at most this many ids at once. */
const MAX_IDS = 300

/** Like the error codes of the server, for a change that has waited for too long. */
export const TOO_OLD = 'TOO_OLD'

/**
 * All changes to shopping lists on their way to the server, one after the other, in the order in
 * which they were made. They stay in the store of this device until the server has confirmed or
 * refused them; repeating one does nothing twice.
 */
export class Outbox {
  readonly #queryClient: QueryClient
  readonly #known: LastKnown
  readonly #store: DeviceStore
  /** Whose changes are being sent. */
  #user: string | undefined
  #isSending = false
  #isStuck = false
  #delay = FIRST_RETRY
  #timer: ReturnType<typeof setTimeout> | undefined
  #request: AbortController | undefined

  constructor(queryClient: QueryClient) {
    this.#queryClient = queryClient
    this.#known = lastKnown(queryClient)
    this.#store = this.#known.store
    this.#store.subscribe(() => this.#onChange())
    window.addEventListener('online', () => this.#sendNow())
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.#sendNow()
    })
    this.#onChange()
  }

  /** What the server has not confirmed yet. */
  pending = (hid: string): Operation[] => this.#waiting().filter((operation) => operation.hid === hid)
  /** What the server will never get, with the reason in `failed`. */
  failed = (hid: string): QueuedOperation[] =>
    this.#store.operations().filter((operation) => operation.hid === hid && operation.failed !== undefined)
  /** Whether what is waiting does so for a connection, and not only for an answer that is about to come. */
  isStuck = () => this.#isStuck
  /** How many changes or texts would be lost by signing out. */
  unsaved = () => this.#store.operations().filter(({ failed, kind }) => failed === undefined || kind === 'add').length
  /** Whether loading the page again now would interrupt or lose something. */
  isOpen = () => this.#isSending || this.#store.hasUnsaved()

  add(hid: string, ...changes: Change[]): void {
    // Only what could not be added stays reported, because its text exists nowhere else.
    this.#store.drop(...this.failed(hid).filter(({ kind }) => kind !== 'add'))
    this.#store.readAgain()
    for (const change of changes) {
      // The order counts, even if the clock has been set back.
      const at = Math.max(Date.now(), (this.#store.operations().at(-1)?.at ?? 0) + 1)
      this.#store.put({ ...change, hid, opId: newId(), at })
    }
    void this.flush()
  }

  /** Sends again what could not be added, with the same ids. */
  retry(hid: string): void {
    const adds = this.failed(hid).filter((operation) => operation.kind === 'add')
    this.#store.drop(...adds)
    this.add(
      hid,
      ...adds.flatMap(({ id, name, quantity, checked }): Change[] => [
        { kind: 'add', id, name, quantity },
        ...(checked ? [{ kind: 'change', id, changes: { checked } } as const] : []),
      ]),
    )
  }
  /** Forgets what failed. */
  dismiss(operations: QueuedOperation[]): void {
    this.#store.drop(...operations.filter(({ failed }) => failed !== undefined))
  }

  /** Sends everything that is waiting; does nothing if this is already going on. */
  async flush(): Promise<void> {
    if (this.#isSending) return
    clearTimeout(this.#timer)
    this.#timer = undefined
    if (this.#waiting().length === 0) return
    this.#isSending = true
    let result: 'done' | 'later' | 'busy' = 'later'
    try {
      result = await onlyOneWindow((isMyTurn) => this.#sendAll(isMyTurn))
    } catch (error) {
      // Whatever it is, it must not stop the queue for ever.
      console.error(error)
    }
    this.#isSending = false
    if (this.#waiting().length === 0) {
      this.#delay = FIRST_RETRY
      this.#setStuck(false)
    } else if (result === 'done') {
      // Added at the very last moment.
      void this.flush()
    } else {
      this.#wait(result === 'busy' ? BUSY_RETRY : undefined)
      if (result === 'later') this.#setStuck(true)
    }
  }

  #waiting = () => this.#store.operations().filter(({ failed }) => failed === undefined)

  #onChange(): void {
    if (this.#store.user !== this.#user) {
      this.#user = this.#store.user
      this.#request?.abort()
      this.#isStuck = false
      this.#sendNow()
    } else if (!this.#isSending && this.#timer === undefined && this.#waiting().length > 0) {
      // From another window, which may be closed before it can send it.
      this.#wait(FIRST_RETRY)
    }
  }
  #sendNow(): void {
    this.#delay = FIRST_RETRY
    void this.flush()
  }
  #wait(ms?: number): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.flush(), ms ?? this.#delay)
    if (ms === undefined) this.#delay = Math.min(this.#delay * 2, MAX_RETRY)
  }
  #setStuck(isStuck: boolean): void {
    if (this.#isStuck === isStuck) return
    this.#isStuck = isStuck
    this.#store.changed()
  }

  async #sendAll(isMyTurn: () => boolean): Promise<'done' | 'later'> {
    // A household for which the server has a problem does not hold up the others.
    const blocked = new Set<string>()
    const tried = new Set<string>()
    for (;;) {
      this.#store.readAgain()
      const user = this.#store.user
      const next = this.#waiting().find(({ hid }) => !blocked.has(hid))
      if (user === undefined || !next) return blocked.size > 0 ? 'later' : 'done'
      // Whatever the reason that it is still there, it is not repeated without a pause.
      if (tried.has(next.opId) || !isMyTurn()) return 'later'
      tried.add(next.opId)
      if (Date.now() - next.at > MAX_AGE) {
        this.#fail(next, TOO_OLD)
        continue
      }
      let outcome: { item: ListItem | null } | { error: unknown }
      try {
        outcome = { item: await this.#send(next, user) }
      } catch (error) {
        outcome = { error }
      }
      // Nothing of this concerns the next person, or anybody after signing out.
      if (this.#store.user !== user) return 'done'
      if ('item' in outcome) {
        await this.#confirm(next, outcome.item, user)
        continue
      }
      const verdict = judge(next, outcome.error)
      if (verdict === 'noConnection') return 'later'
      if (verdict === 'serverProblem') blocked.add(next.hid)
      else if (verdict === 'householdGone') this.#known.loseHousehold(next.hid)
      else {
        if (verdict === 'itemGone') this.#dropChange(next)
        else this.#fail(next, (outcome.error as ApiError).code)
        refreshSoon(this.#queryClient, shoppingQuery(next.hid).queryKey, { isOwn: true })
      }
    }
  }

  async #send(operation: QueuedOperation, user: string): Promise<ListItem | null> {
    const request = new AbortController()
    this.#request = request
    const timeout = setTimeout(() => request.abort(), TIMEOUT)
    const slow = setTimeout(() => this.#setStuck(true), SLOW)
    // As a mutation, so that the rules for all writes hold here too, see createQueryClient.
    const mutation = this.#queryClient.getMutationCache().build(this.#queryClient, {
      mutationFn: () => send(operation, { signal: request.signal, headers: { 'x-acting-user': user } }),
      meta: { affects: [] },
      gcTime: 0,
    })
    try {
      return await mutation.execute(undefined)
    } finally {
      clearTimeout(timeout)
      clearTimeout(slow)
    }
  }

  /** First into the list, then out of the queue, so that nothing jumps back in between. */
  async #confirm(operation: QueuedOperation, item: ListItem | null, user: string): Promise<void> {
    const { hid } = operation
    const { queryKey } = shoppingQuery(hid)
    const before = this.#queryClient.getQueryData(queryKey)
    // An answer that is still on its way may be from before.
    await this.#queryClient.cancelQueries({ queryKey })
    if (this.#store.user !== user) return
    if (before) this.#queryClient.setQueryData(queryKey, (items) => items ?? before)
    const replaced = operation.kind === 'remove' ? operation.ids : [operation.id]
    this.#known.changeItems(hid, (items) => {
      const others = items.filter(({ id }) => !replaced.includes(id))
      return item ? [...others, item] : others
    })
    this.#store.drop(operation)
    this.#delay = FIRST_RETRY
    this.#setStuck(false)
    // The message about the own change leads here as well, but it may not arrive.
    refreshSoon(this.#queryClient, queryKey, { isOwn: true })
    this.#known.reload()
  }

  /** Of an item that is no longer there. */
  #dropChange(operation: QueuedOperation): void {
    // Another window may not have known yet that the item could not be added.
    const add = this.failed(operation.hid).find((other) => other.kind === 'add' && operation.kind === 'change' && other.id === operation.id)
    if (add && operation.kind === 'change') this.#store.put({ ...add, ...operation.changes })
    this.#store.drop(operation)
  }

  /** The person learns about it, and what comes after it goes on. */
  #fail(operation: QueuedOperation, code: string): void {
    if (operation.kind !== 'add') return this.#store.put({ ...operation, failed: code })
    const { id, hid } = operation
    const later = this.#waiting().filter(
      (other) => other.hid === hid && other.opId !== operation.opId && (other.kind === 'remove' ? other.ids.includes(id) : other.id === id),
    )
    // Without the item, later changes to it can only fail. What it has become since is what counts.
    let latest: QueuedOperation | undefined = { ...operation, failed: code }
    for (const change of later) {
      if (change.kind === 'remove') latest = undefined
      else if (change.kind === 'change' && latest) latest = { ...latest, ...change.changes }
    }
    if (latest) this.#store.put(latest)
    else this.#store.drop(operation)
    for (const change of later) {
      const others = change.kind === 'remove' ? change.ids.filter((other) => other !== id) : []
      if (change.kind === 'remove' && others.length > 0) this.#store.put({ ...change, ids: others })
      else this.#store.drop(change)
    }
  }
}

type Verdict = 'noConnection' | 'serverProblem' | 'householdGone' | 'itemGone' | 'refused'

/** What an error means for the change that was sent. */
function judge(operation: Operation, error: unknown): Verdict {
  const { status, code } = error instanceof ApiError ? error : new ApiError(500, 'UNKNOWN')
  // Until the same person has signed in again. If it is somebody else, everything is removed.
  if (status === 401 || hasCode(error, 'OTHER_USER')) return 'noConnection'
  if (status === 0 || status === 408 || status === 429) return 'noConnection'
  if (status >= 500 || isUnreachable(error)) return 'serverProblem'
  if (code === 'MOVED_OUT') return 'householdGone'
  if (status === 404) return operation.kind === 'change' ? 'itemGone' : 'householdGone'
  return 'refused'
}

/** Returns the item as it is stored now, or null if there is none (any more). */
async function send(operation: QueuedOperation, options: { signal: AbortSignal; headers: Record<string, string> }) {
  const { hid } = operation
  switch (operation.kind) {
    case 'add': {
      const { id, name, quantity } = operation
      const params = { path: { hid } }
      const body = { id, name, quantity }
      const { item } = await call(client.POST('/api/v1/households/{hid}/shopping', { params, body, ...options }))
      return item
    }
    case 'change': {
      const params = { path: { hid, id: operation.id } }
      const body = operation.changes
      return call(client.PATCH('/api/v1/households/{hid}/shopping/{id}', { params, body, ...options }))
    }
    case 'remove': {
      const params = { path: { hid } }
      for (let start = 0; start < operation.ids.length; start += MAX_IDS) {
        const body = { ids: operation.ids.slice(start, start + MAX_IDS) }
        await call(client.POST('/api/v1/households/{hid}/shopping/remove', { params, body, ...options }))
      }
      return null
    }
  }
}

const outboxes = new WeakMap<QueryClient, Outbox>()

/** The one of this window. */
export function outbox(queryClient: QueryClient): Outbox {
  let instance = outboxes.get(queryClient)
  if (!instance) outboxes.set(queryClient, (instance = new Outbox(queryClient)))
  return instance
}
