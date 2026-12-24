import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { newId } from '../../api/client'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { Form } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from './dates'
import { EntryFormEnd } from './EntryFormEnd'
import { addsUp, expenseDraft, newExpense, peopleFor, readExpense, type ExpenseDraft } from './expense'
import { ExpenseFields } from './ExpenseFields'
import { PhotoList, PhotoPicker, usePhotoDrafts, usePhotoQueue } from './photos'
import { useEntryForm } from './useEntryForm'

export function NewExpensePage() {
  const household = useHousehold()
  return (
    <Loaded fullPage query={useQuery(membersQuery(household.id))}>
      {(members) => <NewExpense household={household} members={members} />}
    </Loaded>
  )
}

function NewExpense({ household, members }: { household: Household; members: Member[] }) {
  const hid = household.id
  const navigate = useNavigate()
  // Stays the same until the expense is saved, so that trying again never books it twice.
  const [id] = useState(newId)
  const photos = usePhotoDrafts()
  const { queue } = usePhotoQueue()
  const money = `/h/${hid}/money`

  const peopleOf = (draft: ExpenseDraft) => peopleFor(draft, members, todayIn(household.timezone)).people
  const form = useEntryForm({
    household,
    id,
    draft: newExpense(household),
    toDraft: expenseDraft,
    read: (draft) => ({ kind: 'expense', ...readExpense(draft, peopleOf(draft)) }),
    onSaved: ({ description }) => {
      // They go on by themselves; the page of the expense shows how far they are.
      queue.send({ hid, entryId: id, title: description }, photos.photos)
      const next = photos.photos.length === 0 ? money : `${money}/entries/${id}`
      return navigate(next, { replace: true, state: { saved: true } })
    },
  })
  return (
    <Page title={t('expense.new')} back={money}>
      <Form onSubmit={() => form.save.mutate()}>
        <ExpenseFields household={household} members={members} value={form.draft} onChange={form.setDraft} />
        <section className="stack">
          <h2>{t('photos.title')}</h2>
          <PhotoList photos={photos.photos} onRemove={photos.remove} />
          <PhotoPicker onPick={photos.add} />
        </section>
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
