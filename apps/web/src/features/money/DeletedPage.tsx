import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { entriesQuery } from '../../api/money'
import { membersQuery } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { formatMoment, t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { EntryRow } from './EntryRow'
import { MoreButton, shownPages } from './MoneyPage'
import { People } from './people'

export function DeletedPage() {
  const household = useHousehold()
  const members = useQuery(membersQuery(household.id))
  const query = useInfiniteQuery(entriesQuery(household.id, true))
  const money = `/h/${household.id}/money`
  return (
    <Page title={t('bookings.deleted')} lead={t('deleted.lead')} back={money}>
      <Loaded query={members}>
        {(list) => (
          <Loaded query={shownPages(query)}>
            {(entries) => {
              if (entries.length === 0) return <p className="empty">{t('deleted.empty')}</p>
              const people = new People(list, household)
              return (
                <ul className="plates" aria-label={t('bookings.deleted')}>
                  {entries.map((entry) => {
                    const at = formatMoment(entry.deletedAt!, household.timezone)
                    const note = people.say('entry.deletedBy', entry.deletedBy ?? '', { at })
                    return (
                      <EntryRow key={entry.id} entry={entry} people={people} to={`${money}/entries/${entry.id}`} note={note} />
                    )
                  })}
                </ul>
              )
            }}
          </Loaded>
        )}
      </Loaded>
      <MoreButton query={query} />
    </Page>
  )
}
