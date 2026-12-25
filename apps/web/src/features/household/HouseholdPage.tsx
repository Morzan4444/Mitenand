import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { membersQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useTold } from '../../useJustSaved'
import { useHousehold } from './HouseholdLayout'
import { Invites } from './Invites'
import { LinksRevoked } from './LinksRevoked'
import { Members } from './Members'
import { Settings } from './Settings'

export function HouseholdPage() {
  const household = useHousehold()
  const [linksRevoked, setLinksRevoked] = useState(useTold('linksRevoked'))
  return (
    <Page title={t('household.title')}>
      {linksRevoked && household.me.role === 'admin' && <LinksRevoked to="#invites" />}
      <Loaded query={useQuery(membersQuery(household.id))}>
        {(members) => (
          <div className="sections">
            <Members household={household} members={members} onLinksRevoked={() => setLinksRevoked(true)} />
            {household.me.role === 'admin' && <Invites household={household} />}
            <Settings household={household} />
          </div>
        )}
      </Loaded>
    </Page>
  )
}
