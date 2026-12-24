import { useQuery } from '@tanstack/react-query'
import { Link, Navigate } from 'react-router'
import { householdsQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useMe } from '../auth/guards'
import { lastHousehold } from './lastHousehold'

/** Opens the household used last; people without one are welcomed. */
export function StartPage() {
  const me = useMe()
  return (
    <Loaded fullPage query={useQuery(householdsQuery)}>
      {(households) => {
        const household = households.find(({ id }) => id === lastHousehold.get()) ?? households[0]
        if (household) return <Navigate to={`/h/${household.id}`} replace />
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
