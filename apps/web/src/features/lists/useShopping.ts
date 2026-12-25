import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { isUnreachable, newId } from '../../api/client'
import { shoppingQuery } from '../../api/lists'
import type { QueuedOperation } from './deviceStore'
import { orKnown, useLastKnown } from './lastKnown'
import { outbox } from './outbox'
import { overlay, type ItemChanges, type ListItem, type Operation } from './overlay'

export type { ItemChanges, ListItem }

/** What did not get through. */
export interface Failed {
  /** Every reason, as an error code, with the names of the items concerned as far as they are known. */
  reasons: { code: string; names: string[] }[]
  /** Of the items that could not be added. */
  ids: string[]
  /** Sends again what could not be added; missing if there is nothing like that. */
  retry?: () => void
  dismiss: () => void
}

/**
 * The shopping list and everything that can be done with it, also without a connection. Changes show
 * at once, before the server has confirmed them. Screens never call the API for the list by themselves.
 */
export function useShopping(hid: string) {
  const queue = outbox(useQueryClient())
  const known = useLastKnown()
  const loaded = useQuery(shoppingQuery(hid))
  const query = orKnown(loaded, known.items(hid))
  const pending = queue.pending(hid)
  const items = overlay(query.data ?? [], pending)

  // Also in another window or after a second attempt. It must not be reported again if somebody
  // changes the item later.
  const arrived = queue.failed(hid).filter((operation) => loaded.data && hasArrived(loaded.data, operation))
  useEffect(() => queue.dismiss(arrived))
  const failures = queue.failed(hid).filter((operation) => !arrived.includes(operation))
  const failedAdds = failures.flatMap((operation) => (operation.kind === 'add' ? [operation.id] : []))
  const failed = failures.length === 0 ? undefined : {
    reasons: reasonsOf(failures, items),
    ids: failedAdds,
    ...(failedAdds.length > 0 && { retry: () => queue.retry(hid) }),
    dismiss: () => queue.dismiss(failures),
  } satisfies Failed
  return {
    /** Whether there is a list to show, from the server or from this device; for `Loaded`. */
    query,
    /** Open ones as they were added, then checked ones, the latest first. Empty until loaded. */
    items,
    /** What could not be added, and what else was refused of the last change made here. */
    failed,
    /** How many changes are waiting for a connection; 0 while they are only on their way. */
    waiting: queue.isStuck() ? pending.length : 0,
    /** Whether the list may be out of date, because the server does not answer. */
    isOffline: query.data !== undefined && (loaded.data === undefined || isUnreachable(loaded.error)),
    /** Returns the id of the new item. */
    add: (name: string, quantity: string) => {
      const id = newId()
      queue.add(hid, { kind: 'add', id, name: name.trim(), quantity: quantity.trim() || null })
      return id
    },
    change: (id: string, changes: ItemChanges) => queue.add(hid, { kind: 'change', id, changes }),
    remove: (ids: string[]) => {
      if (ids.length > 0) queue.add(hid, { kind: 'remove', ids })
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
function reasonsOf(failures: QueuedOperation[], items: ListItem[]): Failed['reasons'] {
  const reasons = new Map<string, string[]>()
  const nameOf = (id: string) => items.filter((item) => item.id === id).map(({ name }) => name)
  for (const operation of failures) {
    const code = operation.failed!
    const names = reasons.get(code) ?? []
    reasons.set(code, names)
    if (operation.kind === 'add') names.push(operation.name)
    else if (operation.kind === 'remove') names.push(...operation.ids.flatMap(nameOf))
    // What was typed is written nowhere else.
    else names.push(...(operation.changes.name === undefined ? nameOf(operation.id) : [operation.changes.name]))
  }
  return [...reasons].map(([code, names]) => ({ code, names }))
}
