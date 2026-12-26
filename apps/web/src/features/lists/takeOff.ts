import { CancelledError, type QueryClient } from '@tanstack/react-query'
import { isUnreachable } from '../../api/client'
import { shoppingQuery, type ListItem } from '../../api/lists'
import { fetchForWrite } from '../../api/queries'
import { lastKnown } from './lastKnown'
import { outbox } from './outbox'
import { overlay } from './overlay'

/**
 * Takes those of the items off the list that are still checked: whoever has unchecked one since
 * still needs it. For after the purchase was saved, when the page may have been left.
 */
export async function takeOffChecked(queryClient: QueryClient, hid: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const checked = overlay(await load(queryClient, hid), outbox(queryClient).pending(hid)).filter(({ checkedAt }) => checkedAt)
  const taken = checked.map(({ id }) => id).filter((id) => ids.includes(id))
  if (taken.length > 0) outbox(queryClient).add(hid, { kind: 'remove', ids: taken })
}

/** The list as it is now. Empty if that cannot be known, so that nothing is taken off by mistake. */
async function load(queryClient: QueryClient, hid: string): Promise<ListItem[]> {
  const { store } = lastKnown(queryClient)
  const { user } = store
  for (;;) {
    try {
      return await fetchForWrite(queryClient, shoppingQuery(hid))
    } catch (error) {
      // Without a connection, what this device last knew has to do.
      if (isUnreachable(error)) return store.items(hid) ?? []
      // The outbox ends every load when it gets a change through. A new person ends it for good.
      if (!(error instanceof CancelledError) || user === undefined || store.user !== user) return []
    }
  }
}
