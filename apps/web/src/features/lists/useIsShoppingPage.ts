import { useMatch } from 'react-router'

/** The only page that also works without a connection, and says itself when there is none. */
export function useIsShoppingPage(): boolean {
  const page = useMatch('/h/:hid/lists/shopping')
  // Where the tab leads; it does nothing but go on to the page.
  const tab = useMatch('/h/:hid/lists')
  return page !== null || tab !== null
}
