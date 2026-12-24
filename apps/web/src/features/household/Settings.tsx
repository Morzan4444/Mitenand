import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { call, client } from '../../api/client'
import { storeHousehold, type Household } from '../../api/queries'
import { Changes } from '../../api/content'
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

type Values = Pick<Household, 'name' | 'currency' | 'timezone'>

function SettingsForm({ household }: { household: Household }) {
  const queryClient = useQueryClient()
  // What the fields showed at first or after the last save, whatever others change meanwhile.
  const [saved, setSaved] = useState<Values>({
    name: household.name,
    currency: household.currency,
    timezone: household.timezone,
  })
  const [changes] = useState(() => new Changes(saved))
  const update = useMutation({
    mutationFn: async (values: Values) => {
      const body = changes.toSend(values)
      if (Object.keys(body).length === 0) return
      const path = { hid: household.id }
      storeHousehold(queryClient, await call(client.PATCH('/api/v1/households/{hid}', { params: { path }, body })))
    },
    onSuccess: (_, values) => {
      changes.saved(values)
      setSaved(values)
    },
  })
  // The server also accepts older names, which the browser does not list.
  const timezones = new Set([saved.timezone, ...Intl.supportedValuesOf('timeZone')])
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
        defaultValue={saved.name}
        onChange={update.reset}
        {...NAME_RULES}
      />
      <SelectField
        label={t('settings.currency')}
        name="currency"
        defaultValue={saved.currency}
        onChange={update.reset}
      >
        {CURRENCIES.map((currency) => (
          <option key={currency}>{currency}</option>
        ))}
      </SelectField>
      <SelectField
        label={t('settings.timezone')}
        name="timezone"
        defaultValue={saved.timezone}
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
