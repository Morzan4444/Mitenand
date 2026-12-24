import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { entryQuery, type Entry } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { Form } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from './dates'
import { EntryFormEnd } from './EntryFormEnd'
import { addsUp, expenseDraft, peopleFor, readExpense, type ExpenseDraft } from './expense'
import { ExpenseFields } from './ExpenseFields'
import { paymentDraft, PaymentFields, readPayment } from './PaymentFields'
import { useEntryForm } from './useEntryForm'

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
  const page = `/h/${household.id}/money/entries/${entry.id}`
  const navigate = useNavigate()
  const peopleOf = (draft: ExpenseDraft) => peopleFor(draft, members, todayIn(household.timezone)).people
  const form = useEntryForm({
    household,
    id: entry.id,
    entry,
    draft: expenseDraft(entry),
    toDraft: expenseDraft,
    read: (draft) => ({ kind: 'expense', ...readExpense(draft, peopleOf(draft)) }),
    onSaved: () => navigate(page, { replace: true }),
  })
  return (
    <Page title={t('expense.edit')} back={page}>
      <Form onSubmit={() => form.save.mutate()}>
        <ExpenseFields household={household} members={members} value={form.draft} onChange={form.setDraft} />
        <EntryFormEnd
          form={form}
          blocked={!addsUp(form.draft, peopleOf(form.draft))}
          household={household}
          members={members}
        />
      </Form>
    </Page>
  )
}

function EditPayment({ household, members, entry }: Props) {
  const page = `/h/${household.id}/money/entries/${entry.id}`
  const navigate = useNavigate()
  const form = useEntryForm({
    household,
    id: entry.id,
    entry,
    draft: paymentDraft(entry),
    toDraft: paymentDraft,
    read: (draft) => ({ kind: 'payment', ...readPayment(draft) }),
    onSaved: () => navigate(page, { replace: true }),
  })
  return (
    <Page title={t('payment.edit')} back={page}>
      <Form onSubmit={() => form.save.mutate()}>
        <PaymentFields household={household} members={members} value={form.draft} onChange={form.setDraft} />
        <EntryFormEnd form={form} household={household} members={members} />
      </Form>
    </Page>
  )
}
