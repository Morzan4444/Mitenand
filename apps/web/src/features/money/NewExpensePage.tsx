import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { newId } from '../../api/client'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { Form } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { joinNames } from '../lists/names'
import { useShopping, type ListItem } from '../lists/useShopping'
import { todayIn } from './dates'
import { EntryFormEnd } from './EntryFormEnd'
import { addsUp, expenseDraft, newExpense, peopleFor, readExpense, type ExpenseDraft } from './expense'
import { ExpenseFields } from './ExpenseFields'
import { PhotoList, PhotoPicker, usePhotoDrafts, usePhotoQueue } from './photos'
import { useEntryForm } from './useEntryForm'

/** What the shopping list passes on in the state of the router: the items that were bought. */
export interface FromShopping {
  shopping: { ids: string[] }
}

export function NewExpensePage() {
  const household = useHousehold()
  const ids = (useLocation().state as Partial<FromShopping> | null)?.shopping?.ids
  return (
    <Loaded fullPage query={useQuery(membersQuery(household.id))}>
      {(members) =>
        ids ? (
          <ShoppingExpense household={household} members={members} ids={ids} />
        ) : (
          <NewExpense household={household} members={members} />
        )
      }
    </Loaded>
  )
}

interface Props {
  household: Household
  members: Member[]
}

function ShoppingExpense({ ids, ...props }: Props & { ids: string[] }) {
  const { query, items, remove } = useShopping(props.household.id)
  return (
    <Loaded fullPage query={query}>
      {() => <NewExpense {...props} shopping={{ checked: items.filter(({ id, checkedAt }) => checkedAt && ids.includes(id)), remove }} />}
    </Loaded>
  )
}

interface NewExpenseProps extends Props {
  /** The items to pay for that are checked at present. */
  shopping?: { checked: ListItem[]; remove: (ids: string[]) => void }
}

function NewExpense({ household, members, shopping }: NewExpenseProps) {
  const hid = household.id
  const navigate = useNavigate()
  // Stays the same until the expense is saved, so that trying again never books it twice.
  const [id] = useState(newId)
  const photos = usePhotoDrafts()
  const { queue } = usePhotoQueue()
  const money = `/h/${hid}/money`
  // As they were when the form was opened, like the description made from them.
  const [bought] = useState(shopping?.checked ?? [])
  const [takeOff, setTakeOff] = useState(true)

  const peopleOf = (draft: ExpenseDraft) => peopleFor(draft, members, todayIn(household.timezone)).people
  const form = useEntryForm({
    household,
    id,
    draft: { ...newExpense(household), description: joinNames(bought.map(({ name }) => name)) },
    toDraft: expenseDraft,
    read: (draft) => ({ kind: 'expense', ...readExpense(draft, peopleOf(draft)) }),
    onSaved: ({ description }) => {
      // They go on by themselves; the page of the expense shows how far they are.
      queue.send({ hid, entryId: id, title: description }, photos.photos)
      // Not awaited: the expense is saved, whatever becomes of this. The list tells if it failed.
      // Somebody who has unchecked an item since still needs it.
      const taken = shopping?.checked.filter(({ id }) => bought.some((item) => item.id === id)) ?? []
      if (takeOff) shopping?.remove(taken.map(({ id }) => id))
      const next = photos.photos.length === 0 ? money : `${money}/entries/${id}`
      return navigate(next, { replace: true, state: { saved: true } })
    },
  })
  return (
    <Page title={t('expense.new')} back={shopping ? `/h/${hid}/lists/shopping` : money}>
      <Form onSubmit={() => form.save.mutate()}>
        <ExpenseFields household={household} members={members} value={form.draft} onChange={form.setDraft} />
        <section className="stack">
          <h2>{t('photos.title')}</h2>
          <PhotoList photos={photos.photos} onRemove={photos.remove} />
          <PhotoPicker onPick={photos.add} />
        </section>
        {bought.length > 0 && (
          <label className="check">
            <input type="checkbox" checked={takeOff} onChange={() => setTakeOff(!takeOff)} />
            {t('shopping.takeOff')}
          </label>
        )}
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
