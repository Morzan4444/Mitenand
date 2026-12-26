import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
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
import { lastKnown, useLastKnown } from '../lists/lastKnown'
import { outbox } from '../lists/outbox'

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
      <Logout userId={me.id} />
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

/** Asks first if something would get lost. */
function Logout({ userId }: { userId: string }) {
  const queryClient = useQueryClient()
  const logout = useMutation({
    mutationFn: () => call(client.POST('/api/v1/auth/logout')),
    meta: { affects: [] },
    onSuccess: async () => {
      await signOut(queryClient)
      lastKnown(queryClient).forgetAll(userId)
      // A full page load leaves nothing of this person in memory.
      window.location.assign('/login')
    },
  })
  // Renders again when a change arrives meanwhile.
  useLastKnown()
  const unsaved = outbox(queryClient).unsaved()
  const [asking, setAsking] = useState(false)
  const isAsking = asking && unsaved > 0
  const question = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const wasAsking = useRef(false)
  useEffect(() => {
    // What had the focus is gone each time.
    if (isAsking) question.current?.focus()
    else if (wasAsking.current && document.activeElement === document.body) button.current?.focus()
    wasAsking.current = isAsking
    // It does not come back by itself with the next change.
    if (!isAsking) setAsking(false)
  }, [isAsking])
  return (
    <>
      <ErrorNotice error={logout.error} />
      {isAsking ? (
        <div ref={question} role="group" tabIndex={-1} className="notice warning" aria-labelledby="unsaved">
          <p id="unsaved">
            {unsaved === 1 ? t('account.unsaved.one') : t('account.unsaved', { count: String(unsaved) })}
          </p>
          <div className="actions">
            <button type="button" className="button danger" disabled={logout.isPending} onClick={() => logout.mutate()}>
              {t('account.logoutAnyway')}
            </button>
            <button type="button" className="button" disabled={logout.isPending} onClick={() => setAsking(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={button}
          type="button"
          className="button"
          disabled={logout.isPending}
          onClick={() => (unsaved > 0 ? setAsking(true) : logout.mutate())}
        >
          {t('account.logout')}
        </button>
      )}
    </>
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
