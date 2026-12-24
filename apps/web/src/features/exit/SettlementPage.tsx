import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import { ApiError, call, client, hasCode } from '../../api/client'
import { entriesChanged, exitChanged, settlementQuery, type Settlement } from '../../api/money'
import { membersQuery, type Household } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { EntryRow } from '../money/EntryRow'
import { People } from '../money/people'
import { Transfers } from '../money/Transfers'
import { isSamePerson } from './samePerson'

/** What somebody who moved out still owes or gets. For themselves, the only screen that is left. */
export function SettlementPage() {
  const household = useHousehold()
  const { mid = '' } = useParams()
  return (
    <Loaded fullPage query={useQuery(settlementQuery(household.id, mid))}>
      {(settlement) => <Details household={household} mid={mid} settlement={settlement} />}
    </Loaded>
  )
}

interface Props {
  household: Household
  mid: string
  settlement: Settlement
}

function Details({ household, mid, settlement }: Props) {
  const { status, balance, transfers, entries, members } = settlement
  const people = new People(members, household)
  const livesHere = household.me.status === 'active'
  const isMe = people.isMe(mid)
  const base = `/h/${household.id}`
  const direction = balance < 0 ? 'owes' : balance > 0 ? 'gets' : 'even'
  return (
    <Page
      title={people.say('settlement.title', mid)}
      {...(livesHere && { back: `${base}/household` })}
      {...(status === 'active' && { lead: t('settlement.stillHere') })}
    >
      <section className={`own-balance ${direction}`} aria-label={t('settlement.balance')}>
        <p>{direction === 'even' ? t('balance.own.even') : people.say(`settlement.${direction}`, mid)}</p>
        {balance !== 0 && <p className="money">{people.money(Math.abs(balance))}</p>}
      </section>
      {status === 'closed' && <p>{t('settlement.closed')}</p>}
      <div className="sections">
        <section>
          {transfers.length > 0 && (
            <>
              <h2 id="transfers">{t('settlement.transfers')}</h2>
              <p>{t(isMe ? 'settlement.transfersHint.you' : 'settlement.transfersHint.other')}</p>
              <Transfers
                hid={household.id}
                transfers={transfers}
                people={people}
                settlement={mid}
                labelledBy="transfers"
              />
            </>
          )}
          {status === 'movedOut' && isMe && balance > 0 && <Waive to={`${base}/members/${mid}/waive`} />}
          {status === 'movedOut' && livesHere && (
            <ForResidents household={household} mid={mid} settlement={settlement} people={people} />
          )}
        </section>
        <section>
          <h2 id="settled">{t('bookings.title')}</h2>
          {entries.length === 0 ? (
            <p>{t('settlement.noEntries')}</p>
          ) : (
            <ul className="plates" aria-labelledby="settled">
              {entries.map((entry) => (
                <EntryRow
                  key={entry.id}
                  entry={entry}
                  people={people}
                  to={livesHere ? `${base}/money/entries/${entry.id}` : undefined}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
    </Page>
  )
}

function Waive({ to }: { to: string }) {
  return (
    <>
      <p>{t('waive.offer')}</p>
      <Link to={to} className="button">
        {t('waive.title')}
      </Link>
    </>
  )
}

/** What the people who still live there can do about it. */
function ForResidents({ household, mid, settlement: { balance }, people }: Props & { people: People }) {
  const members = useQuery(membersQuery(household.id))
  const isAdmin = household.me.role === 'admin'
  const base = `/h/${household.id}/members/${mid}`
  const name = people.name(mid)
  return (
    <Loaded query={members}>
      {(list) => {
        const target = list.find(({ id }) => id === mid)
        const me = list.find(({ id }) => id === household.me.id)
        // Whoever moved back in cannot write off their own debt, but the credit is theirs to waive.
        const isOwn = target !== undefined && me !== undefined && isSamePerson(target, me)
        return (
          <>
            {balance > 0 && (isOwn ? <Waive to={`${base}/waive`} /> : <p>{t('settlement.credit', { name })}</p>)}
            {balance < 0 && isOwn && <p>{t('writeOff.own')}</p>}
            {balance < 0 && !isOwn && !isAdmin && <p>{t('writeOff.adminsOnly')}</p>}
            {balance < 0 && !isOwn && isAdmin && (
              <>
                <p>{t('writeOff.offer', { name })}</p>
                <Link to={`${base}/write-off`} className="button">
                  {t('writeOff.title')}
                </Link>
              </>
            )}
            {balance === 0 && (isAdmin ? <Close hid={household.id} mid={mid} name={name} /> : <p>{t('close.adminsOnly')}</p>)}
            {isAdmin && <Link to={`${base}/exit`}>{t('exit.correct')}</Link>}
          </>
        )
      }}
    </Loaded>
  )
}

function Close({ hid, mid, name }: { hid: string; mid: string; name: string }) {
  const queryClient = useQueryClient()
  const close = useMutation({
    mutationFn: () =>
      call(client.POST('/api/v1/households/{hid}/members/{mid}/close', { params: { path: { hid, mid } } })),
    onSuccess: () => exitChanged(queryClient, hid),
    // Other due expenses may have to be booked first, so the balances shown here can be outdated.
    onError: () => entriesChanged(queryClient, hid),
  })
  const details =
    close.error instanceof ApiError
      ? (close.error.details as { templates?: { description: string }[] } | undefined)
      : undefined
  const list = new Intl.ListFormat('de').format((details?.templates ?? []).map((template) => `«${template.description}»`))
  return (
    <>
      <h2>{t('close.title')}</h2>
      <p>{t('close.explain', { name })}</p>
      <ErrorNotice
        error={close.error}
        texts={{ RECURRING_OPEN: list ? t('close.recurringOpenNamed', { name, list }) : t('error.RECURRING_OPEN') }}
      />
      {hasCode(close.error, 'RECURRING_OPEN') && (
        <Link to={`/h/${hid}/money/recurring`} className="button">
          {t('close.toRecurring')}
        </Link>
      )}
      <ConfirmButton
        label={t('close.submit')}
        confirmLabel={t('close.confirm')}
        disabled={close.isPending}
        onConfirm={() => close.mutate()}
      />
    </>
  )
}
