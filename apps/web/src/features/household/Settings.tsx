import { useMutation, useQueryClient } from '@tanstack/react-query'
import { call, client } from '../../api/client'
import { storeHousehold, type Household } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { NAME_RULES, SelectField, TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Notice } from '../../components/Notice'
import { t } from '../../i18n/de'
import { CURRENCIES } from './CreateHouseholdPage'

export function Settings({ household }: { household: Household }) {
  return (
    <section>
      <h2>{t('settings.title')}</h2>
      {household.me.role === 'admin' ? (
        <SettingsForm household={household} />
      ) : (
        <>
          <dl className="facts">
            <dt>{t('settings.currency')}</dt>
            <dd>{household.currency}</dd>
            <dt>{t('settings.timezone')}</dt>
            <dd>{household.timezone}</dd>
          </dl>
          <p>{t('settings.adminsOnly')}</p>
        </>
      )}
    </section>
  )
}

function SettingsForm({ household }: { household: Household }) {
  const queryClient = useQueryClient()
  const update = useMutation({
    mutationFn: (body: Pick<Household, 'name' | 'currency' | 'timezone'>) =>
      call(client.PATCH('/api/v1/households/{hid}', { params: { path: { hid: household.id } }, body })),
    onSuccess: (changed) => storeHousehold(queryClient, changed),
  })
  // The server also accepts older names, which the browser does not list.
  const timezones = new Set([household.timezone, ...Intl.supportedValuesOf('timeZone')])
  return (
    <Form
      onSubmit={({ name = '', currency, timezone = '' }) =>
        update.mutate({ name, currency: currency as Household['currency'], timezone })
      }
    >
      <TextField
        label={t('settings.name')}
        name="name"
        autoComplete="off"
        defaultValue={household.name}
        onChange={update.reset}
        {...NAME_RULES}
      />
      <SelectField
        label={t('settings.currency')}
        name="currency"
        defaultValue={household.currency}
        onChange={update.reset}
      >
        {CURRENCIES.map((currency) => (
          <option key={currency}>{currency}</option>
        ))}
      </SelectField>
      <SelectField
        label={t('settings.timezone')}
        name="timezone"
        defaultValue={household.timezone}
        onChange={update.reset}
      >
        {[...timezones].sort().map((timezone) => (
          <option key={timezone}>{timezone}</option>
        ))}
      </SelectField>
      <ErrorNotice error={update.error} />
      {update.isSuccess && <Notice>{t('common.saved')}</Notice>}
      <SubmitButton pending={update.isPending}>{t('common.save')}</SubmitButton>
    </Form>
  )
}
