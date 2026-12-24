import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router'
import { householdsQuery, type Household } from '../../api/queries'
import { Icon, type IconName } from '../../components/Icon'
import { Loaded, LoadingPage } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { t, type TextKey } from '../../i18n/de'
import { lastHousehold } from './lastHousehold'

const tabs: { path: string; icon: IconName; label: TextKey }[] = [
  { path: '', icon: 'home', label: 'nav.home' },
  { path: 'money', icon: 'money', label: 'nav.money' },
  { path: 'household', icon: 'household', label: 'nav.household' },
]

/** The frame around all screens of one household, with the main navigation. */
export function HouseholdLayout() {
  const { hid } = useParams()
  const households = useQuery(householdsQuery)
  const household = households.data?.find(({ id }) => id === hid)
  const id = household?.id
  useEffect(() => {
    if (id) lastHousehold.set(id)
  }, [id])

  return (
    <Loaded fullPage query={households}>
      {() => {
        // Somebody may just have joined on another device.
        if (!household) return households.isFetching ? <LoadingPage /> : <NotFoundPage />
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
              {tabs.map(({ path, icon, label }) => (
                <NavLink key={path} to={path} end>
                  <Icon name={icon} />
                  {t(label)}
                </NavLink>
              ))}
            </nav>
            <Outlet key={household.id} context={household} />
          </div>
        )
      }}
    </Loaded>
  )
}

/** The household of the current screen; only below `HouseholdLayout`. */
export const useHousehold = () => useOutletContext<Household>()
