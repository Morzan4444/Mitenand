import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { hasCode } from '../../api/client'
import { entryQuery, type Change, type Entry } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from './dates'
import { ChangeItem } from './EntryPage'
import { addsUp, expenseDraft, peopleFor, readExpense } from './expense'
import { ExpenseFields } from './ExpenseFields'
import { FormEnd } from './FormEnd'
import { paymentDraft, PaymentFields, readPayment } from './PaymentFields'
import { People } from './people'
import { useEntryEdit } from './useEntryEdit'

export function EditEntryPage() {
  const household = useHousehold()
  const { eid = '' } = useParams()
  const members = useQuery(membersQuery(household.id))
  const entry = useQuery(entryQuery(household.id, eid))
  return (
    <Loaded fullPage query={members}>
      {(list) => (
        <Loaded fullPage query={entry}>
          {(data) => <EditEntry key={data.id} household={household} members={list} entry={data} />}
        </Loaded>
      )}
    </Loaded>
  )
}

interface Props {
  household: Household
  members: Member[]
  entry: Entry
}

function EditEntry({ entry, ...props }: Props) {
  // If somebody deletes it while the form is open, saving explains that; the inputs stay until then.
  const [opened] = useState(entry)
  if (opened.deletedAt || opened.kind === 'writeOff') return <NotFoundPage />
  return opened.kind === 'expense' ? <EditExpense {...props} entry={opened} /> : <EditPayment {...props} entry={opened} />
}

function EditExpense({ household, members, entry }: Props) {
  const edit = useEntryEdit(household.id, entry, expenseDraft)
  const { people } = peopleFor(edit.draft, members, todayIn(household.timezone))
  return (
    <Page title={t('expense.edit')} back={`/h/${household.id}/money/entries/${entry.id}`}>
      <Form onSubmit={() => edit.save.mutate(() => ({ kind: 'expense', ...readExpense(edit.draft, people) }))}>
        <ExpenseFields household={household} members={members} value={edit.draft} onChange={edit.setDraft} />
        <EditEnd edit={edit} blocked={!addsUp(edit.draft, people)} household={household} members={members} />
      </Form>
    </Page>
  )
}

function EditPayment({ household, members, entry }: Props) {
  const edit = useEntryEdit(household.id, entry, paymentDraft)
  return (
    <Page title={t('payment.edit')} back={`/h/${household.id}/money/entries/${entry.id}`}>
      <Form onSubmit={() => edit.save.mutate(() => ({ kind: 'payment', ...readPayment(edit.draft) }))}>
        <PaymentFields household={household} members={members} value={edit.draft} onChange={edit.setDraft} />
        <EditEnd edit={edit} blocked={false} household={household} members={members} />
      </Form>
    </Page>
  )
}

interface EndProps {
  edit: Pick<ReturnType<typeof useEntryEdit>, 'save' | 'catchUp' | 'missed'>
  blocked: boolean
  household: Household
  members: Member[]
}

function EditEnd({ edit: { save, catchUp, missed }, blocked, household, members }: EndProps) {
  const deleted = hasCode(save.error, 'NOT_FOUND') || hasCode(catchUp.error, 'NOT_FOUND')
  return (
    <>
      {missed.length > 0 && <Missed changes={missed} household={household} members={members} />}
      <FormEnd>
        <ErrorNotice
          error={catchUp.error ?? save.error}
          texts={{ ENTRY_CHANGED: t('entry.changed'), NOT_FOUND: t('entry.deletedMeanwhile') }}
        />
        {hasCode(save.error, 'ENTRY_CHANGED') && !deleted ? (
          <button type="button" className="button primary" disabled={catchUp.isPending} onClick={() => catchUp.mutate()}>
            {t('entry.loadCurrent')}
          </button>
        ) : (
          <SubmitButton pending={save.isPending || blocked || deleted}>{t('common.save')}</SubmitButton>
        )}
        {deleted && (
          <Link to={`/h/${household.id}/money/deleted`} className="button">
            {t('bookings.deleted')}
          </Link>
        )}
      </FormEnd>
    </>
  )
}

/** What others have changed while this form was open. */
function Missed({ changes, household, members }: { changes: Change[]; household: Household; members: Member[] }) {
  const people = new People(members, household)
  return (
    <div role="status" className="notice">
      <p>{t('entry.merged')}</p>
      <ul className="history">
        {changes.map((change) => (
          <ChangeItem key={change.at} change={change} household={household} people={people} />
        ))}
      </ul>
    </div>
  )
}
