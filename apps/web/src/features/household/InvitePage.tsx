import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { call, client, hasCode } from '../../api/client'
import { inviteQuery, meQuery, storeHousehold, type Household, type User } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded } from '../../components/Loading'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { loginPath, registerPath } from '../auth/LoginPage'

export function InvitePage() {
  const { code = '' } = useParams()
  const state = useLocation().state as { confirmed?: true } | null
  const me = useQuery(meQuery)
  const invite = useQuery(inviteQuery(code))
  const confirmed = state?.confirmed && <Notice>{t('verify.confirmed')}</Notice>

  if (invite.data?.valid === false || hasCode(invite.error, 'NOT_FOUND')) {
    return (
      <Page title={t('invite.invalid.title')} lead={t('invite.invalid.lead')}>
        {confirmed}
        <Link to="/" className="button primary">
          {t('common.toStart')}
        </Link>
      </Page>
    )
  }
  return (
    <Loaded fullPage query={invite}>
      {({ householdName }) => (
        <Page title={householdName} lead={t('invite.lead')} eyebrow={t('invite.invitedTo')}>
          {confirmed}
          <Loaded query={me}>
            {(user) =>
              user ? (
                <Join code={code} user={user} />
              ) : (
                <>
                  <Link to={registerPath(code)} className="button primary">
                    {t('register.title')}
                  </Link>
                  <Link to={loginPath(code)} className="button">
                    {t('invite.haveAccount')}
                  </Link>
                </>
              )
            }
          </Loaded>
        </Page>
      )}
    </Loaded>
  )
}

function Join({ code, user }: { code: string; user: User }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const join = useMutation({
    mutationFn: () => call(client.POST('/api/v1/invites/{code}/accept', { params: { path: { code } } })),
    onSuccess: (household) => storeHousehold(queryClient, household),
  })
  /** Only while the page is on the screen. */
  const onSuccess = ({ id }: Household) => navigate(`/h/${id}`, { replace: true })
  return (
    <>
      <p>{t('invite.signedInAs', { name: user.name })}</p>
      <ErrorNotice error={join.error} texts={{ LIMIT_REACHED: t('invite.limit') }} />
      {hasCode(join.error, 'ALREADY_MEMBER') ? (
        <Link to="/" className="button primary">
          {t('common.toStart')}
        </Link>
      ) : (
        <button type="button" className="button primary" disabled={join.isPending} onClick={() => join.mutate(undefined, { onSuccess })}>
          {t('invite.join')}
        </button>
      )}
    </>
  )
}
