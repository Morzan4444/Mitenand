import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { call, client, hasCode } from '../../api/client'
import { meQuery } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Form, SubmitButton } from '../../components/Form'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { NewPasswordField } from './RegisterPage'
import { useLinkParams } from './useLinkParams'

export function ResetPage() {
  const token = useLinkParams().get('token')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const reset = useMutation({
    mutationFn: (body: { token: string; password: string }) => call(client.POST('/api/v1/auth/reset', { body })),
    onSuccess: () => {
      // The server has ended all sessions, including one in this browser.
      queryClient.setQueryData(meQuery.queryKey, null)
      return navigate('/login', { replace: true, state: { passwordReset: true } })
    },
  })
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
      <Form key={token} onSubmit={({ password = '' }) => reset.mutate({ token, password })}>
        <NewPasswordField label={t('field.newPassword')} />
        <ErrorNotice error={reset.error} />
        <SubmitButton pending={reset.isPending}>{t('reset.submit')}</SubmitButton>
      </Form>
    </Page>
  )
}
