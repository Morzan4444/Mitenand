import { dueDates } from '@wg-app/money'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { call, client } from '../../api/client'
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
  // The server cannot recognise a repeated request here, so a second press must not send one.
  const sending = useRef(false)
  const create = useMutation({
    mutationFn: async () => {
      const body = readTemplate(draft, residents)
      return call(client.POST('/api/v1/households/{hid}/recurring', { params: { path: { hid } }, body }))
    },
    onSuccess: () => {
      void recurringChanged(queryClient, hid)
      return navigate(list, { replace: true })
    },
    onError: () => {
      sending.current = false
    },
  })
  return (
    <Page title={t('recurring.new')} back={list}>
      <Form
        onSubmit={() => {
          if (sending.current) return
          sending.current = true
          create.mutate()
        }}
      >
        <TemplateFields household={household} members={members} value={draft} onChange={setDraft} />
        <AlreadyDue draft={draft} today={today} />
        <FormEnd>
          <ErrorNotice error={create.error} texts={{ NETWORK_ERROR: t('recurring.maybeSaved') }} />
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
