import type { Share, Split } from '@wg-app/money'
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiError, call, client, newId } from '../../api/client'
import { balancesQuery, entryKeys, settlementQuery, type Balances, type Settlement } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { AmountInput } from '../../components/AmountInput'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { FormEnd } from '../money/FormEnd'
import { People } from '../money/people'
import { emptySplit, readSplit, type SplitDraft } from '../money/split'
import { SplitFields } from '../money/SplitFields'

/** Spreads a debt that will not be paid any more over the people who live there. */
export function WriteOffPage() {
  const household = useHousehold()
  const { mid = '' } = useParams()
  const settlement = useInfiniteQuery(settlementQuery(household.id, mid))
  const members = useQuery(membersQuery(household.id))
  const balances = useQuery(balancesQuery(household.id))
  return (
    <Loaded fullPage query={members}>
      {(list) => (
        <Loaded fullPage query={settlement}>
          {(data) => (
            <Loaded fullPage query={balances}>
              {(now) => <WriteOff household={household} mid={mid} settlement={data} members={list} balances={now} />}
            </Loaded>
          )}
        </Loaded>
      )}
    </Loaded>
  )
}

interface FormProps {
  household: Household
  mid: string
  settlement: Settlement
}

function WriteOff({ household, mid, settlement, members, balances }: FormProps & { members: Member[]; balances: Balances }) {
  const debt = -settlement.balance
  const target = members.find(({ id }) => id === mid)
  if (!target) return <NotFoundPage />
  // Also after an attempt whose answer got lost.
  if (debt <= 0) return <NothingToSettle household={household} mid={mid} kind="writeOff" text={t('settle.nothingOpen')} />
  if (target.isSelf) return <NothingToSettle household={household} mid={mid} kind="writeOff" text={t('writeOff.own')} />
  const people = new People(members, household)
  const others = members.filter(({ status }) => status === 'active')
  const before = (id: string) => balances.balances.find(({ memberId }) => memberId === id)?.balance ?? 0
  return (
    <Settle
      household={household}
      mid={mid}
      kind="writeOff"
      max={debt}
      others={others}
      people={people}
      preview={({ amount, shares }) => (
        <table>
          <thead>
            <tr>
              <th scope="col">{t('settle.person')}</th>
              <th scope="col">{t('settle.before')}</th>
              <th scope="col">{t('settle.after')}</th>
            </tr>
          </thead>
          <tbody>
            {[{ memberId: mid, amount: -amount }, ...shares].map((share) => (
              <tr key={share.memberId}>
                <th scope="row">{people.name(share.memberId)}</th>
                <td>{people.balance(share.memberId, before(share.memberId))}</td>
                <td>{people.balance(share.memberId, before(share.memberId) - share.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    />
  )
}

/** Gives up the own credit. Whoever moved out sees neither the balances nor all members. */
export function WaivePage() {
  const household = useHousehold()
  const { mid = '' } = useParams()
  return (
    <Loaded fullPage query={useInfiniteQuery(settlementQuery(household.id, mid))}>
      {(settlement) => <WaiveCredit household={household} mid={mid} settlement={settlement} />}
    </Loaded>
  )
}

function WaiveCredit({ household, mid, settlement: { balance, members, transfers } }: FormProps) {
  if (balance <= 0) return <NothingToSettle household={household} mid={mid} kind="waive" text={t('settle.nothingOpen')} />
  const people = new People(members, household)
  return (
    <Settle
      household={household}
      mid={mid}
      kind="waive"
      max={balance}
      others={members.filter(({ id }) => id !== mid)}
      // Those who owe the money, as far as it is visible from here.
      chosen={transfers.map(({ fromId }) => fromId)}
      people={people}
      preview={({ amount, shares }) => (
        <ul className="plates">
          <li className="plate">
            <strong>{people.name(mid)}</strong>
            <span>{t('waive.own', { before: people.money(balance), after: people.money(balance - amount) })}</span>
          </li>
          {shares.map((share) => (
            <li key={share.memberId} className="plate">
              <strong>{people.name(share.memberId)}</strong>
              <span>{t('waive.relief', { amount: people.money(share.amount) })}</span>
            </li>
          ))}
        </ul>
      )}
    />
  )
}

interface NothingProps {
  household: Household
  mid: string
  kind: 'writeOff' | 'waive'
  text: string
}

/** Leads back to the settlement, where everything else is explained. */
function NothingToSettle({ household, mid, kind, text }: NothingProps) {
  return (
    <Page title={t(`${kind}.title`)} lead={text}>
      <div className="actions">
        <Link to={`/h/${household.id}/members/${mid}/settlement`} replace className="button">
          {t('settle.toSettlement')}
        </Link>
      </div>
    </Page>
  )
}

interface Decision {
  amount: number
  split: Split
  shares: Share[]
}

interface SettleProps {
  household: Household
  mid: string
  kind: 'writeOff' | 'waive'
  max: number
  others: { id: string; name: string }[]
  chosen?: string[]
  people: People
  preview: (decision: Decision) => ReactNode
}

/** First the amount and who takes part, then what it leads to, and only then the confirmation. */
function Settle({ household, mid, kind, max, others, chosen, people, preview }: SettleProps) {
  const hid = household.id
  const navigate = useNavigate()
  const [id] = useState(newId)
  const [amount, setAmount] = useState<number | null>(max)
  const [splitDraft, setSplitDraft] = useState<SplitDraft>({ ...emptySplit, chosen: chosen ?? null })
  const [problem, setProblem] = useState<ApiError>()
  const [decision, setDecision] = useState<Decision>()
  const back = `/h/${hid}/members/${mid}/settlement`

  const book = useMutation({
    mutationFn: ({ amount, split }: Decision) => {
      const options = { params: { path: { hid, mid } }, body: { id, amount, split } }
      return call(
        kind === 'waive'
          ? client.POST('/api/v1/households/{hid}/members/{mid}/waive', options)
          : client.POST('/api/v1/households/{hid}/members/{mid}/write-off', options),
      )
    },
    meta: { affects: entryKeys(hid) },
  })

  if (decision) {
    // Only while the page is on the screen.
    const onSuccess = () => navigate(back, { replace: true })
    return (
      <Page title={t(`${kind}.check`)} lead={t(`${kind}.checkLead`)}>
        {preview(decision)}
        <ErrorNotice error={book.error} texts={{ ID_IN_USE: t('settle.alreadyBooked') }} />
        <div className="actions">
          <button type="button" className="button primary" disabled={book.isPending} onClick={() => book.mutate(decision, { onSuccess })}>
            {t(`${kind}.submit`, { amount: people.money(decision.amount) })}
          </button>
          <button type="button" className="button" disabled={book.isPending} onClick={() => setDecision(undefined)}>
            {t('settle.change')}
          </button>
        </div>
      </Page>
    )
  }

  const { split, shares, rest } = readSplit(splitDraft, amount, others)
  const check = () => {
    book.reset()
    if (!split) return setProblem(new ApiError(0, 'NO_PARTICIPANTS'))
    if (amount === null || rest !== 0) return setProblem(new ApiError(0, 'SHARE_SUM_MISMATCH'))
    if (amount > max) return setProblem(new ApiError(0, 'AMOUNT_TOO_HIGH'))
    setProblem(undefined)
    setDecision({ amount, split, shares })
  }
  return (
    <Page title={t(`${kind}.title`)} lead={t(`${kind}.lead`, { name: people.name(mid) })} back={back}>
      <Form onSubmit={check}>
        <AmountInput
          label={t('amount.label')}
          hint={t('settle.max', { amount: people.money(max) })}
          currency={household.currency}
          value={amount}
          onChange={setAmount}
          required
        />
        <SplitFields
          people={others}
          amount={amount}
          currency={household.currency}
          value={splitDraft}
          onChange={setSplitDraft}
        />
        <FormEnd>
          <ErrorNotice error={problem} />
          <SubmitButton pending={rest !== 0}>{t('settle.preview')}</SubmitButton>
        </FormEnd>
      </Form>
    </Page>
  )
}
