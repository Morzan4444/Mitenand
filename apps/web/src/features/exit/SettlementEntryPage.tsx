import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useParams } from 'react-router'
import { entryQuery, settlementQuery, type Entry } from '../../api/money'
import type { Household } from '../../api/queries'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { DeleteEntry, Facts, Shares } from '../money/EntryPage'
import { entryTitle } from '../money/EntryRow'
import { explainEffect } from '../money/effect'
import { shownPages } from '../money/MoneyPage'
import { People } from '../money/people'

/** An entry for people who moved out: to look at, without photos and history. */
export function SettlementEntryPage() {
  const household = useHousehold()
  const { mid = '', eid = '' } = useParams()
  const settlement = useInfiniteQuery(settlementQuery(household.id, mid))
  const entry = useQuery(entryQuery(household.id, eid))
  return (
    <Loaded fullPage query={shownPages(settlement)}>
      {({ members }) => (
        <Loaded fullPage query={entry}>
          {(data) => <Details household={household} mid={mid} entry={data} people={new People(members, household)} />}
        </Loaded>
      )}
    </Loaded>
  )
}

function Details({ household, mid, entry, people }: { household: Household; mid: string; entry: Entry; people: People }) {
  const { kind, createdBy } = entry
  const back = `/h/${household.id}/members/${mid}/settlement`
  // All that the server still lets them change: a payment they recorded, perhaps in an earlier stay.
  const isOwnPayment =
    kind === 'payment' &&
    createdBy !== null &&
    (people.isMe(createdBy) || household.openSettlements.includes(createdBy))
  return (
    <Page title={entryTitle(entry, people)} eyebrow={t(`entry.${kind}`)} back={back}>
      <p className="amount-large money">{people.money(entry.amount)}</p>
      <p>{explainEffect(mid, entry, people)}</p>
      <section className="stack">
        <Facts entry={entry} people={people} />
        {entry.shares.length > 0 && <Shares entry={entry} people={people} />}
        {isOwnPayment && <DeleteEntry hid={household.id} entry={entry} next={back} />}
      </section>
    </Page>
  )
}
