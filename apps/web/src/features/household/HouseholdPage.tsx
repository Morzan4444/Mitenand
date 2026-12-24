import { useQuery } from '@tanstack/react-query'
import { membersQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from './HouseholdLayout'
import { Invites } from './Invites'
import { Members } from './Members'
import { Settings } from './Settings'

export function HouseholdPage() {
  const household = useHousehold()
  return (
    <Page title={t('household.title')}>
      <Loaded query={useQuery(membersQuery(household.id))}>
        {(members) => (
          <div className="sections">
            <Members household={household} members={members} />
            {household.me.role === 'admin' && <Invites household={household} />}
            <Settings household={household} />
          </div>
        )}
      </Loaded>
    </Page>
  )
}
