import { useQuery } from '@tanstack/react-query'
import { Link, Navigate } from 'react-router'
import { householdsQuery, meQuery } from '../../api/queries'
import { Loaded, LoadingPage } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { orKnown, useLastKnown } from '../lists/lastKnown'
import { lastHousehold } from './lastHousehold'

/** Opens the household used last; people without one are welcomed. */
export function StartPage() {
  const { data: me } = useQuery(meQuery)
  const households = useQuery(householdsQuery)
  const query = orKnown(households, useLastKnown().households())
  const isStandIn = query !== households
  return (
    <Loaded fullPage query={query} quiet={isStandIn}>
      {(households) => {
        const household = households.find(({ id }) => id === lastHousehold.get()) ?? households[0]
        // Without a connection, nothing but the shopping list would open.
        if (household) return <Navigate to={`/h/${household.id}${isStandIn ? '/lists/shopping' : ''}`} replace />
        // The connection has just come back, and the answer is on its way.
        if (!me) return <LoadingPage />
        return (
          <Page title={t('welcome.title', { name: me.name })} lead={t('welcome.lead')}>
            <Link to="/households/new" className="button primary">
              {t('households.create')}
            </Link>
            <Link to="/account" className="button">
              {t('account.title')}
            </Link>
          </Page>
        )
      }}
    </Loaded>
  )
}
