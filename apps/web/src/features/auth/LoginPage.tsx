import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { call, client } from '../../api/client'
import { signIn } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useInviteCode } from './guards'

export function LoginPage() {
  const queryClient = useQueryClient()
  const invite = useInviteCode()
  const state = useLocation().state as { passwordReset?: true } | null
  const login = useMutation({
    mutationFn: (body: { email: string; password: string }) => call(client.POST('/api/v1/auth/login', { body })),
    // GuestsOnly then leads on.
    onSuccess: (user) => signIn(queryClient, user),
  })
  return (
    <Page title={t('login.title')} {...(invite && { lead: t('login.invited') })}>
      {state?.passwordReset && <Notice>{t('reset.done')}</Notice>}
      <Form onSubmit={({ email = '', password = '' }) => login.mutate({ email, password })}>
        <TextField label={t('field.email')} name="email" type="email" autoComplete="username" required />
        <TextField
          label={t('field.password')}
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={200}
          required
        />
        <ErrorNotice error={login.error} />
        <SubmitButton pending={login.isPending}>{t('login.submit')}</SubmitButton>
      </Form>
      <p>
        <Link to="/forgot">{t('login.forgot')}</Link>
      </p>
      <p className="aside">
        {t('login.noAccount')} <Link to={registerPath(invite)}>{t('register.title')}</Link>
      </p>
    </Page>
  )
}

export const registerPath = (invite: string | undefined) => (invite ? `/register?invite=${invite}` : '/register')
export const loginPath = (invite: string | undefined) => (invite ? `/login?invite=${invite}` : '/login')
