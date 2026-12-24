import { useInfiniteQuery, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { Link } from 'react-router'
import { balancesQuery, entriesQuery, recurringQuery, type Balances, type Entry } from '../../api/money'
import { membersQuery, type Household } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded } from '../../components/Loading'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useJustSaved } from '../../useJustSaved'
import { useHousehold } from '../household/HouseholdLayout'
import { PausedTemplates } from '../recurring/PausedTemplates'
import { EntryRow } from './EntryRow'
import { OwnBalance } from './OwnBalance'
import { ownBalance, People } from './people'
import { Transfers } from './Transfers'

export function MoneyPage() {
  const household = useHousehold()
  const saved = useJustSaved()
  const members = useQuery(membersQuery(household.id))
  const balances = useQuery(balancesQuery(household.id))
  const recurring = useQuery(recurringQuery(household.id))
  const entries = useInfiniteQuery(entriesQuery(household.id))
  return (
    <Page title={t('money.title')}>
      {saved && <Notice>{t('common.saved')}</Notice>}
      <Loaded query={members}>
        {(list) => {
          const people = new People(list, household)
          return (
            <Loaded query={balances}>
              {(data) => (
                <>
                  <OwnBalance cents={ownBalance(data, household)} people={people} />
                  <div className="actions">
                    <Link to="new" className="button primary">
                      {t('expense.new')}
                    </Link>
                    <Link to="payment" className="button">
                      {t('payment.new')}
                    </Link>
                  </div>
                  <Loaded query={recurring}>
                    {(templates) => <PausedTemplates templates={templates} people={people} hid={household.id} />}
                  </Loaded>
                  <div className="sections">
                    <BalanceSection household={household} data={data} people={people} />
                    <Bookings query={entries} people={people} />
                  </div>
                </>
              )}
            </Loaded>
          )
        }}
      </Loaded>
    </Page>
  )
}

function BalanceSection({ household, data, people }: { household: Household; data: Balances; people: People }) {
  return (
    <section>
      <h2 id="balances">{t('balances.title')}</h2>
      <ul className="plates" aria-labelledby="balances">
        {data.balances.map(({ memberId, name, status, balance }) => (
          <li key={memberId} className="plate balance">
            <strong>{name}</strong>
            <span className={balance < 0 ? 'owes' : 'gets'}>{people.balance(memberId, balance)}</span>
            {status !== 'active' && (
              <Link to={`/h/${household.id}/members/${memberId}/settlement`}>{t('balances.settlement')}</Link>
            )}
          </li>
        ))}
      </ul>
      {data.suggestions.length > 0 && (
        <>
          <h3 id="suggestions">{t('transfer.title')}</h3>
          <Transfers hid={household.id} transfers={data.suggestions} people={people} labelledBy="suggestions" />
        </>
      )}
    </section>
  )
}

const useEntries = (hid: string) => useInfiniteQuery(entriesQuery(hid))
type EntriesResult = ReturnType<typeof useEntries>

function Bookings({ query, people }: { query: EntriesResult; people: People }) {
  return (
    <section>
      <h2 id="bookings">{t('bookings.title')}</h2>
      <Loaded query={shownPages(query)}>
        {(entries) =>
          entries.length === 0 ? (
            <div className="empty">
              <h3>{t('money.empty.title')}</h3>
              <p>{t('money.empty.lead')}</p>
            </div>
          ) : (
            <ul className="plates" aria-labelledby="bookings">
              {entries.map((entry) => (
                <EntryRow key={entry.id} entry={entry} people={people} to={`entries/${entry.id}`} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <MoreButton query={query} />
      <div className="links">
        <Link to="recurring">{t('recurring.title')}</Link>
        <Link to="deleted">{t('bookings.deleted')}</Link>
      </div>
    </section>
  )
}

/** The pages that are there; `MoreButton` tells by itself that the next one is missing. */
export const shownPages = (query: EntriesResult): UseQueryResult<Entry[]> =>
  (query.isFetchNextPageError ? { ...query, error: null } : query) as UseQueryResult<Entry[]>

/** Loads the next page of entries. */
export function MoreButton({ query }: { query: EntriesResult }) {
  if (!query.hasNextPage) return null
  return (
    <>
      {query.isFetchNextPageError && <ErrorNotice error={query.error} />}
      <button
        type="button"
        className="button"
        disabled={query.isFetchingNextPage}
        onClick={() => void query.fetchNextPage()}
      >
        {t('bookings.more')}
      </button>
    </>
  )
}
