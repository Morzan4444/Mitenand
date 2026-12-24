import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { call, client } from '../../api/client'
import { meQuery, operatorQuery, signOut } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { NAME_RULES, TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { ExportButton } from './ExportButton'
import { useMe } from './guards'

export function AccountPage() {
  const me = useMe()
  const queryClient = useQueryClient()
  const rename = useMutation({
    mutationFn: (name: string) => call(client.PATCH('/api/v1/me', { body: { name } })),
    onSuccess: (user) => {
      // Somebody else may have signed in while the answer was on its way.
      queryClient.setQueryData(meQuery.queryKey, (me) => (me?.id === user.id ? user : me))
    },
    // The lists of members contain the name as well.
    meta: { affects: [meQuery.queryKey, ['household']] },
  })
  const logout = useMutation({
    mutationFn: () => call(client.POST('/api/v1/auth/logout')),
    meta: { affects: [] },
    onSuccess: async () => {
      await signOut(queryClient)
      // A full page load leaves nothing of this person in memory.
      window.location.assign('/login')
    },
  })
  return (
    <Page title={t('account.title')} back="/">
      <Form onSubmit={({ name = '' }) => rename.mutate(name)}>
        <TextField
          label={t('field.name')}
          hint={t('field.nameHint')}
          name="name"
          autoComplete="name"
          defaultValue={me.name}
          onChange={rename.reset}
          {...NAME_RULES}
        />
        <ErrorNotice error={rename.error} />
        {rename.isSuccess && <Notice>{t('common.saved')}</Notice>}
        <SubmitButton pending={rename.isPending}>{t('common.save')}</SubmitButton>
      </Form>
      <dl className="facts">
        <dt>{t('account.email')}</dt>
        <dd>{me.email}</dd>
      </dl>
      <ErrorNotice error={logout.error} />
      <button type="button" className="button" disabled={logout.isPending} onClick={() => logout.mutate()}>
        {t('account.logout')}
      </button>
      <section className="aside stack">
        <h2>{t('export.title')}</h2>
        <p>{t('export.lead')}</p>
        <ExportButton />
      </section>
      <OperatorLink />
      <section className="aside stack">
        <h2>{t('deleteAccount.title')}</h2>
        <p>{t('deleteAccount.hint')}</p>
        <Link to="/account/delete">{t('deleteAccount.link')}</Link>
      </section>
    </Page>
  )
}

/** Asks only here whether this person runs the server, so that nobody else pays for it on every page. */
function OperatorLink() {
  const { data } = useQuery({ ...operatorQuery, retry: false, refetchOnWindowFocus: false })
  if (!data) return null
  return (
    <section className="aside stack">
      <h2>{t('operator.title')}</h2>
      <Link to="/operator">{t('operator.link')}</Link>
    </section>
  )
}
