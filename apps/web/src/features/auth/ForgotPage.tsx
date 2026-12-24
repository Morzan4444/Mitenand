import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { call, client } from '../../api/client'
import { ErrorNotice } from '../../components/ErrorNotice'
import { TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { MailSent } from './MailSent'

export function ForgotPage() {
  // Kept for coming back from the page about the mail.
  const [typed, setTyped] = useState<string>()
  const request = useMutation({
    mutationFn: (email: string) => call(client.POST('/api/v1/auth/forgot', { body: { email } })),
  })
  if (request.isSuccess) {
    return <MailSent lead={t('mailSent.forgot', { email: request.variables })} onAgain={request.reset} />
  }
  return (
    <Page title={t('forgot.title')} lead={t('forgot.lead')}>
      <Form
        onSubmit={({ email = '' }) => {
          setTyped(email)
          request.mutate(email)
        }}
      >
        <TextField
          label={t('field.email')}
          name="email"
          type="email"
          autoComplete="username"
          defaultValue={typed}
          required
        />
        <ErrorNotice error={request.error} />
        <SubmitButton pending={request.isPending}>{t('forgot.submit')}</SubmitButton>
      </Form>
      <p>
        <Link to="/login">{t('forgot.backToLogin')}</Link>
      </p>
    </Page>
  )
}
