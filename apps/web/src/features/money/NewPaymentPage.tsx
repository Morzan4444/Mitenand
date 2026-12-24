import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { call, client, hasCode, newId } from '../../api/client'
import { entriesChanged } from '../../api/money'
import { membersQuery } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { FormEnd } from './FormEnd'
import { newPayment, PaymentFields, readPayment } from './PaymentFields'

export function NewPaymentPage() {
  const household = useHousehold()
  const hid = household.id
  const money = `/h/${hid}/money`
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [id] = useState(newId)
  const [draft, setDraft] = useState(() => newPayment(household))
  const create = useMutation({
    mutationFn: async () => {
      const body = { id, ...readPayment(draft) }
      return call(client.POST('/api/v1/households/{hid}/payments', { params: { path: { hid } }, body }))
    },
    onSuccess: () => {
      void entriesChanged(queryClient, hid)
      return navigate(money, { replace: true, state: { saved: true } })
    },
    // An earlier attempt may have arrived although its answer got lost.
    onError: () => entriesChanged(queryClient, hid),
  })
  return (
    <Page title={t('payment.new')} lead={t('payment.lead')} back={money}>
      <Loaded query={useQuery(membersQuery(hid))}>
        {(members) => (
          <Form onSubmit={() => create.mutate()}>
            <PaymentFields household={household} members={members} value={draft} onChange={setDraft} />
            <FormEnd>
              <ErrorNotice error={create.error} texts={{ ID_IN_USE: t('payment.alreadySaved') }} />
              {hasCode(create.error, 'ID_IN_USE') && (
                <Link to={`${money}/entries/${id}/edit`} className="button">
                  {t('payment.editSaved')}
                </Link>
              )}
              <SubmitButton pending={create.isPending}>{t('common.save')}</SubmitButton>
            </FormEnd>
          </Form>
        )}
      </Loaded>
    </Page>
  )
}
