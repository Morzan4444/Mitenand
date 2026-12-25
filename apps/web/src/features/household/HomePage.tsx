import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { balancesQuery, recurringQuery } from '../../api/money'
import { membersQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { OwnBalance } from '../money/OwnBalance'
import { ownBalance, People } from '../money/people'
import { PausedTemplates } from '../recurring/PausedTemplates'
import { DueTasks } from './DueTasks'
import { Facade } from './Facade'
import { useHousehold } from './HouseholdLayout'
import { NextSteps } from './NextSteps'
import { OpenShopping } from './OpenShopping'

export function HomePage() {
  const household = useHousehold()
  // Every visit has to load something below /households/:hid, as here. The server takes that as a
  // sign that the household is in use; otherwise it is deleted some day. The list of households
  // does not count, and the warning mails link to this page.
  const members = useQuery(membersQuery(household.id))
  const balances = useQuery(balancesQuery(household.id))
  const recurring = useQuery(recurringQuery(household.id))
  const mayInvite = household.me.role === 'admin'
  return (
    <Page title={household.name} titleHidden>
      <Loaded query={members}>
        {(list) => {
          const residents = list.filter(({ status }) => status === 'active')
          const people = new People(list, household)
          return (
            <div className="home">
              <div className="home-balance">
                <Loaded query={balances}>
                  {(data) => (
                    <OwnBalance cents={ownBalance(data, household)} people={people}>
                      <Link to="money/new" className="button primary">
                        {t('expense.new')}
                      </Link>
                    </OwnBalance>
                  )}
                </Loaded>
              </div>
              <div className="home-house">
                <Facade residents={residents} mayInvite={mayInvite} />
                {residents.length === 1 && mayInvite && <p>{t('home.alone')}</p>}
              </div>
              <div className="home-next">
                <DueTasks household={household} />
                <OpenShopping hid={household.id} />
                <Loaded query={recurring}>
                  {(templates) => (
                    <>
                      <PausedTemplates templates={templates} people={people} hid={household.id} />
                      {/* A failure is already reported next to the own balance. */}
                      {balances.data && (
                        <NextSteps transfers={balances.data.suggestions} templates={templates} people={people} />
                      )}
                    </>
                  )}
                </Loaded>
              </div>
            </div>
          )
        }}
      </Loaded>
    </Page>
  )
}
