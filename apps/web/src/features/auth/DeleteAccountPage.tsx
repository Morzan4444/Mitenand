import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { ApiError, call, client, hasCode } from '../../api/client'
import { balancesQuery, settlementQuery, type Entry } from '../../api/money'
import { householdsQuery, signOut, type Household } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { formatDay, t } from '../../i18n/de'
import { lastHousehold } from '../household/lastHousehold'
import { lastKnown } from '../lists/lastKnown'
import { EntryRow } from '../money/EntryRow'
import { ownBalance, People } from '../money/people'
import { ExportButton } from './ExportButton'
import { useMe } from './guards'

/** First what will happen and the password, then the question whether it is really meant. */
export function DeleteAccountPage() {
  const me = useMe()
  const queryClient = useQueryClient()
  const [password, setPassword] = useState('')
  const [asking, setAsking] = useState(false)
  const remove = useMutation({
    mutationFn: () => call(client.DELETE('/api/v1/me', { body: { password } })),
    // Loading anything after the end of the session would lead to the login page.
    meta: { affects: [] },
    onSuccess: async () => {
      lastHousehold.forget()
      await signOut(queryClient)
      lastKnown(queryClient).forgetAll(me.id)
      // A full page load leaves nothing of this person in memory, and "back" does not lead here.
      window.location.replace('/account/deleted')
    },
    onError: () => setAsking(false),
  })

  if (asking) {
    return (
      <Page title={t('deleteAccount.ask')} lead={t('deleteAccount.askLead')}>
        <div className="actions">
          <button type="button" className="button danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {t('deleteAccount.confirm')}
          </button>
          <button type="button" className="button" disabled={remove.isPending} onClick={() => setAsking(false)}>
            {t('common.cancel')}
          </button>
        </div>
      </Page>
    )
  }
  return (
    <Page title={t('deleteAccount.title')} back="/account">
      <ul className="bullets">
        <li>{t('deleteAccount.memberships')}</li>
        <li>{t('deleteAccount.name')}</li>
        <li>{t('deleteAccount.balances')}</li>
        <li>{t('deleteAccount.credit')}</li>
        <li>{t('deleteAccount.access')}</li>
        <li>{t('deleteAccount.content')}</li>
      </ul>
      <section className="stack">
        <h2>{t('export.title')}</h2>
        <p>{t('deleteAccount.exportFirst')}</p>
        <ExportButton />
      </section>
      <OpenBalances />
      <Form
        onSubmit={() => {
          remove.reset()
          setAsking(true)
        }}
      >
        <TextField
          label={t('field.password')}
          type="password"
          autoComplete="current-password"
          maxLength={200}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
        <DeletionError error={remove.error} />
        <SubmitButton pending={false}>{t('deleteAccount.next')}</SubmitButton>
      </Form>
    </Page>
  )
}

function OpenBalances() {
  return (
    <section className="stack">
      <h2 id="open">{t('deleteAccount.open')}</h2>
      <Loaded query={useQuery(householdsQuery)}>
        {(households) =>
          households.length === 0 ? (
            <p>{t('deleteAccount.noHouseholds')}</p>
          ) : (
            <ul className="plates" aria-labelledby="open">
              {households.map((household) => (
                <li key={household.id} className="plate">
                  <strong>
                    <Link to={`/h/${household.id}`}>{household.name}</Link>
                  </strong>
                  {household.me.status === 'active' && <Current household={household} />}
                  {household.openSettlements.map((mid) => (
                    <OpenSettlement key={mid} household={household} mid={mid} />
                  ))}
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </section>
  )
}

function Current({ household }: { household: Household }) {
  const query = useQuery(balancesQuery(household.id))
  return <Loaded query={query}>{(balances) => <Balance household={household} cents={ownBalance(balances, household)} />}</Loaded>
}

/** After moving out, now or in an earlier stay: whoever moved back in can still have one open. */
function OpenSettlement({ household, mid }: { household: Household; mid: string }) {
  const query = useInfiniteQuery(settlementQuery(household.id, mid))
  return (
    <Loaded query={query}>
      {({ balance }) =>
        mid === household.me.id ? (
          <Balance household={household} cents={balance} />
        ) : (
          <Link to={`/h/${household.id}/members/${mid}/settlement`}>
            {t('deleteAccount.earlier', { balance: ownBalanceText(household, balance) })}
          </Link>
        )
      }
    </Loaded>
  )
}

const Balance = ({ household, cents }: { household: Household; cents: number }) => (
  <span>{ownBalanceText(household, cents)}</span>
)

function ownBalanceText(household: Household, cents: number): string {
  if (cents === 0) return t('balance.own.even')
  return t('deleteAccount.balance', { balance: new People([], household).balance(household.me.id, cents) })
}

/** Names the household that stands in the way and leads there. */
function DeletionError({ error }: { error: unknown }) {
  const { data: households = [] } = useQuery(householdsQuery)
  const details = (error instanceof ApiError ? error.details : undefined) as
    | { household?: { id: string; name: string }; entries?: Entry[]; more?: boolean }
    | undefined
  const name = details?.household?.name ?? ''
  const household = households.find(({ id }) => id === details?.household?.id)
  return (
    <>
      <ErrorNotice
        error={error}
        texts={{
          WRONG_PASSWORD: t('deleteAccount.wrongPassword'),
          LAST_ADMIN: t('deleteAccount.lastAdmin', { name }),
          EXPENSES_AFTER_EXIT: t('deleteAccount.expensesAfter', { name }),
        }}
      />
      {household && hasCode(error, 'LAST_ADMIN') && (
        <Link to={`/h/${household.id}/household`} className="button">
          {t('deleteAccount.toMembers', { name })}
        </Link>
      )}
      {household && hasCode(error, 'EXPENSES_AFTER_EXIT') && (
        <ul className="plates" aria-label={t('exit.expenses')}>
          {details?.entries?.map((entry) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              people={new People([], household)}
              note={formatDay(entry.date)}
              to={`/h/${household.id}/money/entries/${entry.id}`}
            />
          ))}
        </ul>
      )}
      {details?.more && <p>{t('exit.moreExpenses')}</p>}
    </>
  )
}

export function AccountDeletedPage() {
  return (
    <Page title={t('accountDeleted.title')} lead={t('accountDeleted.lead')}>
      <Link to="/login" className="button">
        {t('accountDeleted.toLogin')}
      </Link>
    </Page>
  )
}
