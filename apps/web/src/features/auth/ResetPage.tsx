import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { call, client, hasCode } from '../../api/client'
import { signOut } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { NewPasswordField } from './RegisterPage'
import { useLinkParams } from './useLinkParams'

export function ResetPage() {
  const token = useLinkParams().get('token')
  // Another link in the same tab starts from the beginning.
  return <Reset key={token} token={token} />
}

function Reset({ token }: { token: string | null }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const reset = useMutation({
    mutationFn: (body: { token: string; password: string }) => call(client.POST('/api/v1/auth/reset', { body })),
    // The server has ended all sessions, including one in this browser.
    onSuccess: () => signOut(queryClient),
  })
  /** Only while the page is on the screen. */
  const onSuccess = () => navigate('/login', { replace: true, state: { passwordReset: true } })
  if (!token || hasCode(reset.error, 'INVALID_TOKEN')) {
    return (
      <Page title={t('link.title')} lead={t('link.reset')}>
        <Link to="/forgot" className="button primary">
          {t('forgot.submit')}
        </Link>
      </Page>
    )
  }
  return (
    <Page title={t('reset.title')} lead={t('reset.lead')}>
      <Form onSubmit={({ password = '' }) => reset.mutate({ token, password }, { onSuccess })}>
        <NewPasswordField label={t('field.newPassword')} />
        <ErrorNotice error={reset.error} />
        <SubmitButton pending={reset.isPending}>{t('reset.submit')}</SubmitButton>
      </Form>
    </Page>
  )
}
