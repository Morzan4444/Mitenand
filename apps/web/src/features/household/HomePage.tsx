import { useQuery } from '@tanstack/react-query'
import { membersQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { Facade } from './Facade'
import { useHousehold } from './HouseholdLayout'

export function HomePage() {
  const household = useHousehold()
  const mayInvite = household.me.role === 'admin'
  return (
    <Page title={household.name} titleHidden>
      <Loaded query={useQuery(membersQuery(household.id))}>
        {(members) => {
          const residents = members.filter(({ status }) => status === 'active')
          return (
            <>
              <Facade residents={residents} mayInvite={mayInvite} />
              {residents.length === 1 && mayInvite && <p>{t('home.alone')}</p>}
            </>
          )
        }}
      </Loaded>
    </Page>
  )
}
