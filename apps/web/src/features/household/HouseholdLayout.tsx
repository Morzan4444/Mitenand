import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useOutletContext, useParams } from 'react-router'
import { useLive } from '../../api/live'
import { householdsQuery, meQuery, type Household } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Icon, type IconName } from '../../components/Icon'
import { Loaded, LoadingPage } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { Page } from '../../components/Page'
import { t, type TextKey } from '../../i18n/de'
import { orKnown, useLastKnown } from '../lists/lastKnown'
import { useIsShoppingPage } from '../lists/useIsShoppingPage'
import { PhotoNotice } from '../money/photos'
import { lastHousehold } from './lastHousehold'

interface Tab {
  path: string
  icon: IconName
  label: TextKey
}

const tabs: Tab[] = [
  { path: '', icon: 'home', label: 'nav.home' },
  { path: 'money', icon: 'money', label: 'nav.money' },
  { path: 'lists', icon: 'lists', label: 'nav.lists' },
  { path: 'household', icon: 'household', label: 'nav.household' },
]

/** Whoever moved out only sees what is left to be settled. */
const settlementTab = ({ me }: Household): Tab => ({
  path: `members/${me.id}/settlement`,
  icon: 'money',
  label: 'nav.settlement',
})
const OPEN_AFTER_EXIT = /\/members\/[^/]+\/(settlement(\/entries\/[^/]+)?|waive)$/

/** The frame around all screens of one household, with the main navigation. */
export function HouseholdLayout() {
  const { hid } = useParams()
  const { pathname } = useLocation()
  const households = useQuery(householdsQuery)
  // Without a connection, the frame and the shopping list open with what this device knows.
  const known = useLastKnown()
  const query = orKnown(households, known.households())
  const household = query.data?.find(({ id }) => id === hid)
  const id = household?.id
  // Only households in which the person lives are stored.
  const movedOut = households.data?.find(({ id, me }) => id === hid && me.status !== 'active')
  const isShoppingPage = useIsShoppingPage()
  const isStandIn = query !== households || known.me() !== undefined
  useEffect(() => {
    if (id) lastHousehold.set(id)
  }, [id])
  useLive(movedOut ? undefined : id)

  return (
    <>
      <PhotoNotice />
      <Loaded fullPage query={query} quiet={isShoppingPage || isStandIn}>
        {() => {
          // Somebody may just have joined on another device.
          if (!household) {
            if (isStandIn) return <NoConnection />
            return households.isFetching ? <LoadingPage /> : <NotFoundPage />
          }
          const settlement = movedOut && settlementTab(movedOut)
          return (
            <div className="household">
              <header>
                <Link to="/households" className="switcher">
                  <strong>{household.name}</strong>
                  <Icon name="switch" />
                  <span className="visually-hidden">{t('households.switch')}</span>
                </Link>
                <Link to="/account" className="account" aria-label={t('nav.account')}>
                  <Icon name="person" />
                </Link>
              </header>
              <nav aria-label={t('nav.label')}>
                {(settlement ? [settlement] : tabs).map(({ path, icon, label }) => (
                  <NavLink key={path} to={path} end={path === ''}>
                    <Icon name={icon} />
                    {t(label)}
                  </NavLink>
                ))}
              </nav>
              {/* Loading the settlement also tells the server that the household is in use, see HomePage. */}
              {isStandIn && !isShoppingPage ? (
                <NoConnection />
              ) : settlement && !OPEN_AFTER_EXIT.test(pathname) ? (
                <Navigate to={settlement.path} replace />
              ) : (
                <Outlet key={household.id} context={household} />
              )}
            </div>
          )
        }}
      </Loaded>
    </>
  )
}

/** Instead of any page that needs more than this device knows. */
function NoConnection() {
  const queries = [useQuery(meQuery), useQuery(householdsQuery)]
  const failed = queries.filter(({ data }) => data === undefined)
  const error = failed.find(({ error }) => error)?.error
  if (!error) return <LoadingPage />
  return (
    <Page title={t('common.failed')}>
      <ErrorNotice error={error} onRetry={() => failed.forEach(({ refetch }) => void refetch())} />
    </Page>
  )
}

/** The household of the current screen; only below `HouseholdLayout`. */
export const useHousehold = () => useOutletContext<Household>()
