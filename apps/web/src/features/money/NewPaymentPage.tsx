import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { newId } from '../../api/client'
import { membersQuery } from '../../api/queries'
import { Form } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { EntryFormEnd } from './EntryFormEnd'
import { newPayment, paymentDraft, PaymentFields, readPayment } from './PaymentFields'
import { useEntryForm } from './useEntryForm'

export function NewPaymentPage() {
  const household = useHousehold()
  const money = `/h/${household.id}/money`
  const navigate = useNavigate()
  const [id] = useState(newId)
  const form = useEntryForm({
    household,
    id,
    draft: newPayment(household),
    toDraft: paymentDraft,
    read: (draft) => ({ kind: 'payment', ...readPayment(draft) }),
    onSaved: () => navigate(money, { replace: true, state: { saved: true } }),
  })
  return (
    <Page title={t('payment.new')} lead={t('payment.lead')} back={money}>
      <Loaded query={useQuery(membersQuery(household.id))}>
        {(members) => (
          <Form onSubmit={() => form.save.mutate()}>
            <PaymentFields household={household} members={members} value={form.draft} onChange={form.setDraft} />
            <EntryFormEnd form={form} household={household} members={members} />
          </Form>
        )}
      </Loaded>
    </Page>
  )
}
