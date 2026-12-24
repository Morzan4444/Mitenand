import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { call, client } from '../../api/client'
import { ErrorNotice } from '../../components/ErrorNotice'
import { NAME_RULES, TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useInviteCode } from './guards'
import { loginPath } from './LoginPage'
import { MailSent } from './MailSent'

export function RegisterPage() {
  const invite = useInviteCode()
  // Kept for coming back from the page about the mail.
  const [typed, setTyped] = useState<{ name: string; email: string; password: string }>()
  const register = useMutation({
    mutationFn: (values: { name: string; email: string; password: string }) =>
      call(client.POST('/api/v1/auth/register', { body: { ...values, ...(invite && { inviteCode: invite }) } })),
  })
  if (register.isSuccess) {
    return <MailSent lead={t('mailSent.register', { email: register.variables.email })} onAgain={register.reset} />
  }
  return (
    <Page title={t('register.title')} {...(invite && { lead: t('register.invited') })}>
      <Form
        onSubmit={({ name = '', email = '', password = '' }) => {
          setTyped({ name, email, password })
          register.mutate({ name, email, password })
        }}
      >
        <TextField
          label={t('field.name')}
          hint={t('field.nameHint')}
          name="name"
          autoComplete="name"
          defaultValue={typed?.name}
          {...NAME_RULES}
        />
        <TextField
          label={t('field.email')}
          name="email"
          type="email"
          autoComplete="username"
          defaultValue={typed?.email}
          required
        />
        <NewPasswordField label={t('field.password')} defaultValue={typed?.password} />
        <ErrorNotice error={register.error} />
        <SubmitButton pending={register.isPending}>{t('register.submit')}</SubmitButton>
      </Form>
      <p className="aside">
        {t('register.haveAccount')} <Link to={loginPath(invite)}>{t('login.submit')}</Link>
      </p>
    </Page>
  )
}

export function NewPasswordField({ label, defaultValue }: { label: string; defaultValue?: string | undefined }) {
  return (
    <TextField
      label={label}
      hint={t('field.passwordHint')}
      name="password"
      type="password"
      autoComplete="new-password"
      defaultValue={defaultValue}
      minLength={10}
      maxLength={200}
      required
    />
  )
}
