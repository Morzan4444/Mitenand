import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { call, client, hasCode } from '../../api/client'
import { Changes } from '../../api/content'
import { recurringKeys, recurringQuery, type Template } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { Page } from '../../components/Page'
import { formatDay, t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from '../money/dates'
import { addsUp } from '../money/expense'
import { FormEnd } from '../money/FormEnd'
import { People } from '../money/people'
import { Choice } from '../money/SplitFields'
import { missedDates, pauseReason } from './rhythm'
import { readTemplate, residentsOf, templateDraft, type TemplateContent } from './template'
import { TemplateFields } from './TemplateFields'

export function EditTemplatePage() {
  const household = useHousehold()
  const { rid } = useParams()
  const members = useQuery(membersQuery(household.id))
  const recurring = useQuery(recurringQuery(household.id))
  return (
    <Loaded fullPage query={members}>
      {(list) => (
        <Loaded fullPage query={recurring}>
          {(templates) => {
            const template = templates.find(({ id }) => id === rid)
            if (!template) return <NotFoundPage />
            return <EditTemplate key={template.id} household={household} members={list} template={template} />
          }}
        </Loaded>
      )}
    </Loaded>
  )
}

function EditTemplate({ household, members, template }: { household: Household; members: Member[]; template: Template }) {
  const hid = household.id
  const list = `/h/${hid}/money/recurring`
  const path = { hid, id: template.id }
  const navigate = useNavigate()
  const residents = residentsOf(members)
  const [changes] = useState(() => new Changes<TemplateContent>(template))
  const [draft, setDraft] = useState(() => templateDraft(template))
  const [missed, setMissed] = useState<'book' | 'skip'>('book')
  // Not as it was when the form was opened: an attempt whose answer got lost may have ended the pause.
  const isPaused = template.pausedReason !== null
  const missedOn = isPaused ? missedDates(template, todayIn(household.timezone)) : []

  /** Only while the form is on the screen. */
  const onSuccess = () => navigate(list, { replace: true })
  const save = useMutation({
    mutationFn: async () => {
      const content = changes.toSend(readTemplate(draft, residents))
      // In one request, so that nothing is stored if it cannot go on like this.
      const body = { ...content, ...(isPaused && { resume: { skipMissed: missed === 'skip' } }) }
      if (Object.keys(body).length === 0) return
      await call(client.PATCH('/api/v1/households/{hid}/recurring/{id}', { params: { path }, body }))
    },
    meta: { affects: recurringKeys(hid) },
  })
  const remove = useMutation({
    mutationFn: async () => {
      try {
        await call(client.DELETE('/api/v1/households/{hid}/recurring/{id}', { params: { path } }))
      } catch (error) {
        // Already gone, perhaps through an earlier attempt whose answer got lost.
        if (!hasCode(error, 'NOT_FOUND')) throw error
      }
    },
    meta: { affects: recurringKeys(hid) },
  })

  return (
    <Page title={t('recurring.edit')} back={list}>
      {isPaused && (
        <section className="notice warning">
          <h2>{t('recurring.isPaused')}</h2>
          <p>{pauseReason(template, new People(members, household).name)}</p>
          <p>{t(template.pausedReason === 'ENTRY_LIMIT' ? 'recurring.howToResumeLimit' : 'recurring.howToResume')}</p>
        </section>
      )}
      <Form onSubmit={() => save.mutate(undefined, { onSuccess })}>
        <TemplateFields household={household} members={members} value={draft} onChange={setDraft} />
        {missedOn.length > 0 && (
          <Choice
            legend={
              missedOn.length === 1
                ? t('recurring.missed.one', { date: formatDay(missedOn[0]!) })
                : t('recurring.missed', { count: String(missedOn.length), date: formatDay(missedOn[0]!) })
            }
            options={[
              { value: 'book', label: t('recurring.missed.book') },
              { value: 'skip', label: t('recurring.missed.skip') },
            ]}
            value={missed}
            onChange={setMissed}
          />
        )}
        <p className="field-hint">{t(isPaused ? 'recurring.editHintPaused' : 'recurring.editHint')}</p>
        <FormEnd>
          <ErrorNotice
            error={save.error}
            {...(missedOn.length > 0 &&
              missed === 'book' && {
                texts: { PAYER_LEFT: t('recurring.payerMissing'), SPLIT_INVALID: t('recurring.participantMissing') },
              })}
          />
          <SubmitButton pending={save.isPending || !addsUp(draft, residents)}>
            {t(isPaused ? 'recurring.saveAndResume' : 'common.save')}
          </SubmitButton>
        </FormEnd>
      </Form>
      <section className="aside stack">
        <p>{t('recurring.deleteHint')}</p>
        <ErrorNotice error={remove.error} />
        <ConfirmButton
          label={t('common.delete')}
          confirmLabel={t('common.deleteConfirm')}
          disabled={remove.isPending}
          onConfirm={() => remove.mutate(undefined, { onSuccess })}
        />
      </section>
    </Page>
  )
}
