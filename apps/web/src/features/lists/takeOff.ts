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
 *
 * As a mutation, so that no new version of the app is loaded before it is done.
 */
export function takeOffChecked(queryClient: QueryClient, hid: string, ids: string[]): Promise<void> {
  const mutationFn = async () => {
    if (ids.length === 0) return
    const checked = overlay(await load(queryClient, hid), outbox(queryClient).pending(hid)).filter(({ checkedAt }) => checkedAt)
    const taken = checked.map(({ id }) => id).filter((id) => ids.includes(id))
    if (taken.length > 0) outbox(queryClient).add(hid, { kind: 'remove', ids: taken })
  }
  return queryClient.getMutationCache().build(queryClient, { mutationFn, meta: { affects: [] } }).execute(undefined)
}

/** More often than the outbox ever gets in the way. Never without end, whatever the reason is. */
const MAX_ATTEMPTS = 20

/** The list as it is now. Empty if that cannot be known, so that nothing is taken off by mistake. */
async function load(queryClient: QueryClient, hid: string): Promise<ListItem[]> {
  const { store } = lastKnown(queryClient)
  const { user } = store
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await fetchForWrite(queryClient, shoppingQuery(hid))
    } catch (error) {
      // Without a connection, what this device last knew has to do.
      if (isUnreachable(error)) return store.items(hid) ?? []
      // The outbox ends every load when it gets a change through. A new person ends it for good.
      if (!(error instanceof CancelledError) || user === undefined || store.user !== user) return []
    }
  }
  return []
}
