import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { call, client } from '../../api/client'
import { storeHousehold, type Household } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { NAME_RULES, SelectField, TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'

export const CURRENCIES = ['CHF', 'EUR', 'USD', 'GBP'] as const satisfies Household['currency'][]

export function CreateHouseholdPage() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const create = useMutation({
    mutationFn: (body: { name: string; currency: Household['currency'] }) =>
      call(client.POST('/api/v1/households', { body })),
    onSuccess: (household) => {
      storeHousehold(queryClient, household)
      return navigate(`/h/${household.id}`, { replace: true })
    },
  })
  return (
    <Page title={t('create.title')} back="/">
      <Form
        onSubmit={({ name = '', currency }) => create.mutate({ name, currency: currency as Household['currency'] })}
      >
        <TextField label={t('create.name')} hint={t('create.nameHint')} name="name" autoComplete="off" {...NAME_RULES} />
        <SelectField label={t('settings.currency')} name="currency">
          {CURRENCIES.map((currency) => (
            <option key={currency}>{currency}</option>
          ))}
        </SelectField>
        <ErrorNotice error={create.error} texts={{ LIMIT_REACHED: t('households.limit') }} />
        <SubmitButton pending={create.isPending}>{t('create.submit')}</SubmitButton>
      </Form>
    </Page>
  )
}
