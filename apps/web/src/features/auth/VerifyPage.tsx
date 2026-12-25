import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { call, client, hasCode } from '../../api/client'
import { signIn, storeHousehold } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { validInviteCode } from './guards'
import { loginPath, registerPath } from './LoginPage'
import { useLinkParams } from './useLinkParams'

export function VerifyPage() {
  const params = useLinkParams()
  const token = params.get('token')
  // Another link in the same tab starts from the beginning.
  return <Verify key={token} token={token} invite={validInviteCode(params.get('invite'))} />
}

function Verify({ token, invite }: { token: string | null; invite: string | undefined }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const verify = useMutation({
    mutationFn: async (body: { token: string; password: string }) => {
      const user = await call(client.POST('/api/v1/auth/verify', { body }))
      await signIn(queryClient, user)
      if (!invite) return { to: '/' }
      try {
        const path = { code: invite }
        const household = await call(client.POST('/api/v1/invites/{code}/accept', { params: { path } }))
        storeHousehold(queryClient, household)
        return { to: `/h/${household.id}` }
      } catch {
        // The account exists now. The page of the invite explains what is wrong, or lets them try again.
        return { to: `/invite/${invite}`, state: { confirmed: true } }
      }
    },
  })
  /** Only while the page is on the screen. */
  const onSuccess = ({ to, state }: { to: string; state?: object }) => navigate(to, { replace: true, state })

  if (!token || hasCode(verify.error, 'INVALID_TOKEN')) {
    return (
      <Page title={t('link.title')} lead={t('link.verify')}>
        <Link to={loginPath(invite)} className="button primary">
          {t('login.submit')}
        </Link>
        <Link to={registerPath(invite)} className="button">
          {t('verify.registerAgain')}
        </Link>
      </Page>
    )
  }
  return (
    <Page title={t('verify.title')} lead={t('verify.lead')}>
      <Form onSubmit={({ password = '' }) => verify.mutate({ token, password }, { onSuccess })}>
        <TextField
          label={t('field.password')}
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={200}
          required
        />
        <ErrorNotice
          error={verify.error}
          texts={{ WRONG_PASSWORD: t('verify.wrongPassword'), TOO_MANY_REQUESTS: t('verify.tooMany') }}
        />
        <SubmitButton pending={verify.isPending}>{t('verify.submit')}</SubmitButton>
      </Form>
      {hasCode(verify.error, 'WRONG_PASSWORD') && (
        <p>
          {t('verify.startOver')} <Link to={registerPath(invite)}>{t('verify.registerAgain')}</Link>
        </p>
      )}
    </Page>
  )
}
