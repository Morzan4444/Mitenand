import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, call, client, hasCode } from '../../api/client'
import { exitKeys, settlementQuery, type Settlement } from '../../api/money'
import { membersQuery, type Household } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useTold } from '../../useJustSaved'
import { useHousehold } from '../household/HouseholdLayout'
import { LinksRevoked } from '../household/LinksRevoked'
import { MoreButton, shownPages } from '../money/MoneyPage'
import { People } from '../money/people'
import { Transfers } from '../money/Transfers'
import { SettlementRow } from './SettlementRow'

/** What somebody who moved out still owes or gets. For themselves, the only screen that is left. */
export function SettlementPage() {
  const household = useHousehold()
  const { mid = '' } = useParams()
  const linksRevoked = useTold('linksRevoked')
  const query = useInfiniteQuery(settlementQuery(household.id, mid))
  return (
    <Loaded fullPage query={shownPages(query)}>
      {(settlement) => (
        <Details
          household={household}
          mid={mid}
          settlement={settlement}
          notice={linksRevoked && household.me.status === 'active' && <LinksRevoked to={`/h/${household.id}/household`} />}
          more={<MoreButton query={query} />}
        />
      )}
    </Loaded>
  )
}

interface Props {
  household: Household
  mid: string
  settlement: Settlement
}

function Details({ household, mid, settlement, notice, more }: Props & { notice: ReactNode; more: ReactNode }) {
  const { status, balance, transfers, entries, members } = settlement
  const livesHere = household.me.status === 'active'
  // Those who live here see everybody elsewhere as well, so the names must be the same as there.
  const everybody = useQuery({ ...membersQuery(household.id), enabled: livesHere })
  const people = new People(everybody.data ?? members, household)
  const isMe = people.isMe(mid)
  const base = `/h/${household.id}`
  const close = useClose(household.id, mid)
  // The new balance takes the button away, so the reason stands next to the open amount,
  // until that is settled.
  const isRefused = balance !== 0 && hasCode(close.error, 'BALANCE_NOT_ZERO')
  const direction = balance < 0 ? 'owes' : balance > 0 ? 'gets' : 'even'
  return (
    <Page
      title={people.say('settlement.title', mid)}
      {...(livesHere && { back: `${base}/household` })}
      {...(status === 'active' && { lead: t('settlement.stillHere') })}
    >
      {notice}
      <section className={`own-balance ${direction}`} aria-label={t('settlement.balance')}>
        <p>{direction === 'even' ? t('balance.own.even') : people.say(`settlement.${direction}`, mid)}</p>
        {balance !== 0 && <p className="money">{people.money(Math.abs(balance))}</p>}
      </section>
      {isRefused && <ErrorNotice error={close.error} />}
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
                // Everybody else has a page for payments of any amount.
                offersPart={!livesHere}
              />
            </>
          )}
          {status === 'movedOut' && isMe && balance > 0 && <Waive to={`${base}/members/${mid}/waive`} />}
          {status === 'movedOut' && livesHere && (
            <ForResidents household={household} mid={mid} settlement={settlement} people={people} close={close} />
          )}
        </section>
        <section>
          <h2 id="settled">{t('bookings.title')}</h2>
          {entries.length === 0 ? (
            <p>{t('settlement.noEntries')}</p>
          ) : (
            <>
              <p>{people.say('settlement.effects', mid)}</p>
              <ul className="plates" aria-labelledby="settled">
                {entries.map((entry) => (
                  <SettlementRow
                    key={entry.id}
                    entry={entry}
                    mid={mid}
                    people={people}
                    to={`${base}/${livesHere ? 'money' : `members/${mid}/settlement`}/entries/${entry.id}`}
                  />
                ))}
              </ul>
            </>
          )}
          {more}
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
function ForResidents({ household, mid, settlement: { balance }, people, close }: Props & { people: People; close: Closing }) {
  const members = useQuery(membersQuery(household.id))
  const isAdmin = household.me.role === 'admin'
  const base = `/h/${household.id}/members/${mid}`
  const name = people.name(mid)
  return (
    <Loaded query={members}>
      {(list) => {
        // Whoever moved back in cannot write off their own debt, but the credit is theirs to waive.
        const isOwn = list.some(({ id, isSelf }) => id === mid && isSelf)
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
            {balance === 0 && (isAdmin ? <Close hid={household.id} name={name} close={close} /> : <p>{t('close.adminsOnly')}</p>)}
            {isAdmin && <Link to={`${base}/exit`}>{t('exit.correct')}</Link>}
          </>
        )
      }}
    </Loaded>
  )
}

function useClose(hid: string, mid: string) {
  return useMutation({
    mutationFn: () =>
      call(client.POST('/api/v1/households/{hid}/members/{mid}/close', { params: { path: { hid, mid } } })),
    meta: { affects: exitKeys(hid) },
  })
}

type Closing = ReturnType<typeof useClose>

function Close({ hid, name, close }: { hid: string; name: string; close: Closing }) {
  const details =
    close.error instanceof ApiError
      ? (close.error.details as { templates?: { description: string }[] } | undefined)
      : undefined
  const list = new Intl.ListFormat('de').format((details?.templates ?? []).map((template) => `«${template.description}»`))
  return (
    <>
      <h2>{t('close.title')}</h2>
      <p>{t('close.explain', { name })}</p>
      {!hasCode(close.error, 'BALANCE_NOT_ZERO') && (
        <ErrorNotice
          error={close.error}
          texts={{ RECURRING_OPEN: list ? t('close.recurringOpenNamed', { name, list }) : t('error.RECURRING_OPEN') }}
        />
      )}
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
