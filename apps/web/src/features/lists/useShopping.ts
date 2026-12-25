import { useMutation, useMutationState, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { ApiError, call, client, newId } from '../../api/client'
import { shoppingQuery, type ShoppingItem } from '../../api/lists'
import { changedNothing, refreshSoon } from '../../api/queries'
import { overlay, type ItemChanges, type ListItem, type Operation } from './overlay'

export type { ItemChanges, ListItem }

/** The server takes at most this many ids at once. */
const MAX_IDS = 300

/** What did not get through. */
export interface Failed {
  /** Every reason with the names of the items concerned, as far as they are known. */
  reasons: { error: Error | null; names: string[] }[]
  /** Of the items that could not be added. */
  ids: string[]
  /** Sends again what could not be added; missing if there is nothing like that. */
  retry?: () => void
  dismiss: () => void
}

/**
 * The shopping list and everything that can be done with it. Changes show at once, before the
 * server has confirmed them. Screens never call the API for the list by themselves.
 */
export function useShopping(hid: string) {
  const queryClient = useQueryClient()
  const query = useQuery(shoppingQuery(hid))
  // Kept outside of this screen, so that every other one shows and reports the same.
  const mutationKey = ['household', hid, 'shopping']
  const writes = useMutationState({
    filters: { mutationKey },
    select: (mutation) => ({ mutation, ...mutation.state, operation: mutation.state.variables as Operation }),
  })
  const items = overlay(
    query.data ?? [],
    writes.filter(({ status }) => status === 'pending').map(({ operation }) => operation),
  )

  const { mutate } = useMutation({
    mutationKey,
    // One after the other, in the order in which they were made.
    scope: { id: mutationKey.join(' ') },
    mutationFn: (operation: Operation) => send(hid, operation),
    meta: { affects: [] },
    // What could not be added is kept nowhere else.
    gcTime: Infinity,
    onSuccess: (item, operation) => store(queryClient, hid, operation, item),
    onSettled: (_data, error) => {
      // The message about the own change leads here as well, but it may not arrive.
      if (!error || !changedNothing(error)) refreshSoon(queryClient, shoppingQuery(hid).queryKey)
    },
  })
  const forget = (list: typeof writes) => {
    const mutations = queryClient.getMutationCache()
    list.forEach(({ mutation }) => mutations.remove(mutation))
  }
  const write = (operation: Operation) => {
    // What could not be added stays, because its text exists nowhere else.
    forget(writes.filter((w) => w.status === 'success' || (w.status === 'error' && w.operation.kind !== 'add')))
    mutate(operation)
  }

  const errors = writes.filter(({ status }) => status === 'error')
  // Only the answer got lost. It must not be reported again if somebody changes the item later.
  const arrived = errors.filter(({ operation }) => query.data && hasArrived(query.data, operation))
  useEffect(() => forget(arrived))
  const failures = errors.filter((w) => !arrived.includes(w))
  const failedAdds = failures.filter(({ operation }) => operation.kind === 'add')
  const failed = failures.length === 0 ? undefined : {
    reasons: reasonsOf(failures, items),
    ids: failedAdds.flatMap(({ operation }) => (operation.kind === 'add' ? [operation.id] : [])),
    ...(failedAdds.length > 0 && {
      retry: () => {
        forget(failedAdds)
        failedAdds.forEach(({ operation }) => write(operation))
      },
    }),
    dismiss: () => forget(failures),
  } satisfies Failed
  return {
    /** Whether the list could be loaded; for `Loaded`. */
    query,
    /** Open ones as they were added, then checked ones, the latest first. Empty until loaded. */
    items,
    /** What could not be added, and what else went wrong with the last change made here. */
    failed,
    /** Returns the id of the new item. */
    add: (name: string, quantity: string) => {
      const id = newId()
      write({ kind: 'add', id, name: name.trim(), quantity: quantity.trim() || null, at: Date.now() })
      return id
    },
    change: (id: string, changes: ItemChanges) => write({ kind: 'change', id, changes, at: Date.now() }),
    remove: (ids: string[]) => {
      if (ids.length > 0) write({ kind: 'remove', ids, at: Date.now() })
    },
  }
}

/** Whether the list of the server already is as the operation wants it. */
function hasArrived(stored: ListItem[], operation: Operation): boolean {
  if (operation.kind === 'remove') return !stored.some(({ id }) => operation.ids.includes(id))
  const item = stored.find(({ id }) => id === operation.id)
  if (!item || operation.kind === 'add') return item !== undefined
  const { name = item.name, quantity = item.quantity, checked = item.checkedAt !== null } = operation.changes
  return name === item.name && quantity === item.quantity && checked === (item.checkedAt !== null)
}

/** Puts together what failed for the same reason. */
function reasonsOf(failures: { error: Error | null; operation: Operation }[], items: ListItem[]): Failed['reasons'] {
  const neverAdded = failures.flatMap(({ operation }) => (operation.kind === 'add' ? [operation.id] : []))
  const reasons = new Map<string, { error: Error | null; names: string[] }>()
  for (const { error, operation } of failures) {
    // Follows from the failure to add it, and says nothing new.
    if (operation.kind === 'change' && neverAdded.includes(operation.id)) continue
    const code = error instanceof ApiError ? error.code : 'UNKNOWN'
    const reason = reasons.get(code) ?? { error, names: [] }
    reasons.set(code, reason)
    if (operation.kind === 'add') {
      reason.names.push(operation.name)
    } else {
      const ids = operation.kind === 'change' ? [operation.id] : operation.ids
      reason.names.push(...items.filter(({ id }) => ids.includes(id)).map(({ name }) => name))
    }
  }
  return [...reasons.values()]
}

/** Returns the item as it is stored now, or null if there is none (any more). */
async function send(hid: string, operation: Operation): Promise<ShoppingItem | null> {
  switch (operation.kind) {
    case 'add': {
      const { id, name, quantity } = operation
      const params = { path: { hid } }
      const { item } = await call(
        client.POST('/api/v1/households/{hid}/shopping', { params, body: { id, name, quantity } }),
      )
      return item
    }
    case 'change': {
      const params = { path: { hid, id: operation.id } }
      return call(client.PATCH('/api/v1/households/{hid}/shopping/{id}', { params, body: operation.changes }))
    }
    case 'remove': {
      for (let start = 0; start < operation.ids.length; start += MAX_IDS) {
        const ids = operation.ids.slice(start, start + MAX_IDS)
        await call(client.POST('/api/v1/households/{hid}/shopping/remove', { params: { path: { hid } }, body: { ids } }))
      }
      return null
    }
  }
}

/** Until the list is loaded again, so that nothing jumps back in between. */
async function store(queryClient: QueryClient, hid: string, operation: Operation, item: ShoppingItem | null) {
  const { queryKey } = shoppingQuery(hid)
  // An answer that is still on its way may be from before.
  await queryClient.cancelQueries({ queryKey })
  const replaced = operation.kind === 'remove' ? operation.ids : [operation.id]
  queryClient.setQueryData(queryKey, (list) => {
    const others = list?.filter(({ id }) => !replaced.includes(id))
    return others && item ? [...others, item] : others
  })
}
