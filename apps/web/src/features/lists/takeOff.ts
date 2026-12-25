import type { QueryClient } from '@tanstack/react-query'
import { shoppingQuery } from '../../api/lists'
import { lastKnown } from './lastKnown'
import { outbox } from './outbox'
import { overlay } from './overlay'

/**
 * Takes those of the items off the list that are still checked: whoever has unchecked one since
 * still needs it. For after the purchase was saved, when the page may have been left.
 */
export async function takeOffChecked(queryClient: QueryClient, hid: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const query = shoppingQuery(hid)
  const items =
    queryClient.getQueryData(query.queryKey) ??
    // Forgotten because something has changed since, see `refresh`.
    (await queryClient.fetchQuery(query).catch(() => lastKnown(queryClient).store.items(hid)))
  const checked = overlay(items ?? [], outbox(queryClient).pending(hid)).filter(({ checkedAt }) => checkedAt)
  const taken = checked.map(({ id }) => id).filter((id) => ids.includes(id))
  if (taken.length > 0) outbox(queryClient).add(hid, { kind: 'remove', ids: taken })
}
