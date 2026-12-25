import { dueDates } from '@wg-app/money'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ApiError, call, client, hasCode, newId } from '../../api/client'
import { Changes, sameContent } from '../../api/content'
import { recurringKeys, recurringQuery, type Template } from '../../api/money'
import { fetchForWrite, membersQuery, type Household, type Member } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from '../money/dates'
import { addsUp, mergeDraft } from '../money/expense'
import { FormEnd } from '../money/FormEnd'
import { emptySplit } from '../money/split'
import { readTemplate, residentsOf, rhythmOf, templateDraft, type TemplateContent, type TemplateDraft } from './template'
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
  /** Everything sent so far. Whether it arrived is not certain. */
  const [sent, setSent] = useState<{ content: TemplateContent; draft: TemplateDraft }[]>([])
  /** Set once it is known to be stored already, with other content than what is entered here. */
  const [stored, setStored] = useState<{ changes: Changes<TemplateContent>; reason: 'changed' | 'booked' }>()

  const update = (body: Partial<TemplateContent>) =>
    call(client.PATCH('/api/v1/households/{hid}/recurring/{id}', { params: { path: { hid, id } }, body }))
  /** Continues with what is stored. The person decides whether to save again. */
  const adopt = (template: Template, reason: 'changed' | 'booked') => {
    const before = sent.find(({ content }) => sameContent(content, contentOf(template))) ?? sent.at(-1)
    const now = templateDraft(template)
    setDraft((mine) => mergeDraft(mine, before?.draft ?? now, now))
    setStored({ changes: new Changes(contentOf(template)), reason })
  }
  const save = useMutation({
    mutationFn: async (): Promise<'done' | 'adopted'> => {
      const content = readTemplate(draft, residents)
      if (stored) {
        const changes = stored.changes.toSend(content)
        if (Object.keys(changes).length > 0) await update(changes)
        return 'done'
      }
      setSent([...sent, { content, draft }])
      try {
        await call(client.POST('/api/v1/households/{hid}/recurring', { params: { path: { hid } }, body: { id, ...content } }))
        return 'done'
      } catch (error) {
        if (!hasCode(error, 'ID_IN_USE')) throw error
      }
      // An earlier attempt has arrived although its answer got lost.
      const templates = await fetchForWrite(queryClient, recurringQuery(hid))
      const template = templates.find((other) => other.id === id)
      if (!template) throw new ApiError(404, 'NOT_FOUND')
      const isOwn = [...sent, { content }].some((attempt) => sameContent(attempt.content, contentOf(template)))
      if (!isOwn) adopt(template, 'changed')
      // What it has booked at once stays as it is, so saving silently would hide that.
      else if (template.startOn <= today) adopt(template, 'booked')
      else {
        await update(new Changes(contentOf(template)).toSend(content))
        return 'done'
      }
      return 'adopted'
    },
    meta: { affects: recurringKeys(hid) },
  })
  // Only while the form is on the screen.
  const submit = () =>
    save.mutate(undefined, {
      onSuccess: (result) => (result === 'done' ? navigate(list, { replace: true }) : undefined),
    })
  return (
    <Page title={t('recurring.new')} back={list}>
      <Form onSubmit={submit}>
        <TemplateFields household={household} members={members} value={draft} onChange={setDraft} />
        {stored ? <Notice>{t(`recurring.stored.${stored.reason}`)}</Notice> : <AlreadyDue draft={draft} today={today} />}
        <FormEnd>
          <ErrorNotice error={save.error} texts={{ LIMIT_REACHED: t('recurring.limit') }} />
          <SubmitButton pending={save.isPending || !addsUp(draft, residents)}>{t('common.save')}</SubmitButton>
        </FormEnd>
      </Form>
    </Page>
  )
}

const contentOf = ({ description, amount, payerId, split, rhythm, startOn, endOn }: Template): TemplateContent => ({
  description,
  amount,
  payerId,
  split,
  rhythm,
  startOn,
  endOn,
})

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
