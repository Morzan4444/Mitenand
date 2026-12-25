import { useMutation, useMutationState, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { call, client, newId } from '../../api/client'
import { shoppingQuery, type ShoppingItem } from '../../api/lists'
import { changedNothing, refreshSoon } from '../../api/queries'
import { overlay, type ItemChanges, type ListItem, type Operation } from './overlay'

export type { ItemChanges, ListItem }

/** The server takes at most this many ids at once. */
const MAX_IDS = 300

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
    select: ({ state: { status, error, variables } }) => ({ status, error, operation: variables as Operation }),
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
    onSuccess: (item, operation) => store(queryClient, hid, operation, item),
    onSettled: (_data, error) => {
      // The message about the own change leads here as well, but it may not arrive.
      if (!error || !changedNothing(error)) refreshSoon(queryClient, shoppingQuery(hid).queryKey)
    },
  })
  const write = (operation: Operation) => {
    const mutations = queryClient.getMutationCache()
    mutations.findAll({ mutationKey, status: 'error' }).forEach((mutation) => mutations.remove(mutation))
    mutate(operation)
  }

  // Only the answer got lost if an item is there after all.
  const hasArrived = (operation: Operation) => operation.kind === 'add' && items.some(({ id }) => id === operation.id)
  const failures = writes.filter(({ status, operation }) => status === 'error' && !hasArrived(operation))
  const namesOf = ({ operation }: (typeof failures)[number]) => {
    if (operation.kind === 'add') return [operation.name]
    const ids = operation.kind === 'change' ? [operation.id] : operation.ids
    return items.filter(({ id }) => ids.includes(id)).map(({ name }) => name)
  }
  return {
    /** Whether the list could be loaded; for `Loaded`. */
    query,
    /** Open ones as they were added, then checked ones, the latest first. Empty until loaded. */
    items,
    /** What was refused since the last change made here: the first reason, and the items concerned. */
    failed: failures[0] && { error: failures[0].error, names: [...new Set(failures.flatMap(namesOf))] },
    add: (name: string, quantity: string) =>
      write({ kind: 'add', id: newId(), name: name.trim(), quantity: quantity.trim() || null, at: Date.now() }),
    change: (id: string, changes: ItemChanges) => write({ kind: 'change', id, changes, at: Date.now() }),
    remove: (ids: string[]) => {
      if (ids.length > 0) write({ kind: 'remove', ids, at: Date.now() })
    },
  }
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
