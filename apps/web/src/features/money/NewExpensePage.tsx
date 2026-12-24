import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { call, client, hasCode, newId } from '../../api/client'
import { entriesChanged, photosChanged } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from './dates'
import { addsUp, newExpense, peopleFor, readExpense } from './expense'
import { ExpenseFields } from './ExpenseFields'
import { FormEnd } from './FormEnd'
import { PhotoList, PhotoPicker, usePhotos } from './photos'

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
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  // Stays the same until the expense is saved, so that trying again never books it twice.
  const [id] = useState(newId)
  const [draft, setDraft] = useState(() => newExpense(household))
  const [saved, setSaved] = useState(false)
  const photos = usePhotos(hid, () => photosChanged(queryClient, hid))
  const money = `/h/${hid}/money`

  const { people } = peopleFor(draft, members, todayIn(household.timezone))
  const create = useMutation({
    mutationFn: async () => {
      const body = { id, ...readExpense(draft, people) }
      return call(client.POST('/api/v1/households/{hid}/expenses', { params: { path: { hid } }, body }))
    },
    onSuccess: () => {
      void entriesChanged(queryClient, hid)
      if (photos.photos.length === 0) return navigate(money, { replace: true, state: { saved: true } })
      setSaved(true)
      void photos.upload(id)
    },
    // An earlier attempt may have arrived although its answer got lost.
    onError: () => entriesChanged(queryClient, hid),
  })

  const complete = saved && photos.photos.every(({ status }) => status === 'done')
  useEffect(() => {
    if (complete) void navigate(`${money}/entries/${id}`, { replace: true })
  }, [complete, navigate, money, id])

  if (saved) {
    const failed = photos.photos.some(({ status }) => status === 'failed')
    return (
      <Page title={t('expense.saved.title')} lead={t(failed ? 'expense.saved.failed' : 'expense.saved.uploading')}>
        <PhotoList photos={photos} entryId={id} />
        {failed && (
          <Link to={`${money}/entries/${id}`} replace className="button">
            {t('expense.saved.continue')}
          </Link>
        )}
      </Page>
    )
  }
  return (
    <Page title={t('expense.new')} back={money}>
      <Form onSubmit={() => create.mutate()}>
        <ExpenseFields household={household} members={members} value={draft} onChange={setDraft} />
        <section className="stack">
          <h2>{t('photos.title')}</h2>
          <PhotoList photos={photos} />
          <PhotoPicker onPick={photos.add} />
        </section>
        <FormEnd>
          <ErrorNotice error={create.error} texts={{ ID_IN_USE: t('expense.alreadySaved') }} />
          {hasCode(create.error, 'ID_IN_USE') && (
            <Link to={`${money}/entries/${id}/edit`} className="button">
              {t('expense.editSaved')}
            </Link>
          )}
          <SubmitButton pending={create.isPending || !addsUp(draft, people)}>{t('common.save')}</SubmitButton>
        </FormEnd>
      </Form>
    </Page>
  )
}
