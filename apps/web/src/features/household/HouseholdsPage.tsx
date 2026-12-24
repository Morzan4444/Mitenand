import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { householdsQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'

export function HouseholdsPage() {
  return (
    <Page title={t('households.title')} back="/">
      <Loaded query={useQuery(householdsQuery)}>
        {(households) => (
          <ul className="plates">
            {households.map(({ id, name, me }) => (
              <li key={id}>
                <Link to={`/h/${id}`} className="plate">
                  <strong>{name}</strong>
                  <span>{t(me.status === 'active' ? `members.role.${me.role}` : 'households.movedOut')}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      <Link to="/households/new" className="button">
        {t('households.create')}
      </Link>
    </Page>
  )
}
