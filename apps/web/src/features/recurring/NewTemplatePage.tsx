import { dueDates } from '@wg-app/money'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { call, client, hasCode, newId } from '../../api/client'
import { recurringChanged } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from '../money/dates'
import { addsUp } from '../money/expense'
import { FormEnd } from '../money/FormEnd'
import { emptySplit } from '../money/split'
import { readTemplate, residentsOf, rhythmOf, type TemplateDraft } from './template'
import { TemplateFields } from './TemplateFields'

export function NewTemplatePage() {
  const household = useHousehold()
  return (
    <Loaded fullPage query={useQuery(membersQuery(household.id))}>
      {(members) => <NewTemplate household={household} members={members} />}
    </Loaded>
  )
}

function NewTemplate({ household, members }: { household: Household; members: Member[] }) {
  const hid = household.id
  const list = `/h/${hid}/money/recurring`
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const today = todayIn(household.timezone)
  const residents = residentsOf(members)
  const [draft, setDraft] = useState<TemplateDraft>({
    description: '',
    amount: null,
    payerId: household.me.id,
    split: emptySplit,
    unit: 'month',
    interval: '1',
    startOn: today,
    endOn: '',
  })
  // Stays the same until it is saved, so that trying again never creates it twice.
  const [id] = useState(newId)
  const create = useMutation({
    mutationFn: async () => {
      const body = { id, ...readTemplate(draft, residents) }
      return call(client.POST('/api/v1/households/{hid}/recurring', { params: { path: { hid } }, body }))
    },
    onSuccess: () => {
      void recurringChanged(queryClient, hid)
      return navigate(list, { replace: true })
    },
    // An earlier attempt may have arrived although its answer got lost.
    onError: () => recurringChanged(queryClient, hid),
  })
  return (
    <Page title={t('recurring.new')} back={list}>
      <Form onSubmit={() => create.mutate()}>
        <TemplateFields household={household} members={members} value={draft} onChange={setDraft} />
        <AlreadyDue draft={draft} today={today} />
        <FormEnd>
          <ErrorNotice error={create.error} texts={{ ID_IN_USE: t('recurring.alreadySaved') }} />
          {hasCode(create.error, 'ID_IN_USE') && (
            <Link to={`${list}/${id}`} className="button">
              {t('recurring.editSaved')}
            </Link>
          )}
          <SubmitButton pending={create.isPending || !addsUp(draft, residents)}>{t('common.save')}</SubmitButton>
        </FormEnd>
      </Form>
    </Page>
  )
}

/** Tells that a start in the past books at once. */
function AlreadyDue({ draft, today }: { draft: TemplateDraft; today: string }) {
  const { startOn, endOn } = draft
  const rhythm = rhythmOf(draft)
  // The server accepts a year at most.
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`
  if (!rhythm || startOn < yearAgo || startOn > today) return null
  const count = dueDates(rhythm, startOn, null, endOn && endOn < today ? endOn : today).length
  if (count === 0) return null
  return <Notice>{count === 1 ? t('recurring.bookedNow.one') : t('recurring.bookedNow', { count: String(count) })}</Notice>
}
