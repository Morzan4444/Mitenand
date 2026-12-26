import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiError, call, client, hasCode } from '../../api/client'
import { tasksQuery } from '../../api/lists'
import { exitKeys, type Entry } from '../../api/money'
import { householdsQuery, membersQuery, type Household, type Member } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { Loaded } from '../../components/Loading'
import { NotFoundPage } from '../../components/NotFoundPage'
import { Page } from '../../components/Page'
import { t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { todayIn } from '../money/dates'
import { EntryRow } from '../money/EntryRow'
import { People } from '../money/people'

/** Sets, corrects or withdraws the day on which somebody moves out. */
export function ExitPage() {
  const household = useHousehold()
  const { mid } = useParams()
  return (
    <Loaded fullPage query={useQuery(membersQuery(household.id))}>
      {(members) => {
        const member = members.find(({ id }) => id === mid)
        return member ? <Exit household={household} members={members} member={member} /> : <NotFoundPage />
      }}
    </Loaded>
  )
}

function Exit({ household, members, member }: { household: Household; members: Member[]; member: Member }) {
  const isMe = member.id === household.me.id
  const allowed = isMe || household.me.role === 'admin'
  return (
    <Page
      title={isMe ? t('exit.title.you') : t('exit.title.other', { name: member.name })}
      back={`/h/${household.id}/household`}
    >
      {!allowed ? (
        <p>{t('exit.notAllowed')}</p>
      ) : member.status === 'closed' ? (
        <p>{t('settlement.closed')}</p>
      ) : (
        <ExitForm household={household} members={members} member={member} isMe={isMe} />
      )}
    </Page>
  )
}

interface Props {
  household: Household
  members: Member[]
  member: Member
  isMe: boolean
}

function ExitForm({ household, members, member, isMe }: Props) {
  const base = `/h/${household.id}`
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [leftOn, setLeftOn] = useState(member.leftOn ?? todayIn(household.timezone))
  const path = { hid: household.id, mid: member.id }

  const save = useMutation({
    mutationFn: () =>
      call(client.PUT('/api/v1/households/{hid}/members/{mid}/exit', { params: { path }, body: { leftOn } })),
    meta: { affects: exitKeys(household.id) },
  })
  /** Only called while the form is on the screen. */
  const goOn = async ({ status }: Pick<Member, 'status'>) => {
    const form = window.location.pathname
    const next = `${base}/${status === 'active' ? 'household' : `members/${member.id}/settlement`}`
    // The server deletes a household that was never used together with the last exit.
    const left = await queryClient.fetchQuery(householdsQuery).catch(() => undefined)
    // Somebody may have gone elsewhere since. To the settlement, HouseholdLayout leads by itself.
    if (![form, next].includes(window.location.pathname)) return
    if (left && !left.some(({ id }) => id === household.id)) return navigate('/households', { replace: true })
    // An admin knows the links, so they also end when one leaves.
    const linksRevoked = !isMe || household.me.role === 'admin'
    return navigate(next, { replace: true, state: linksRevoked ? { linksRevoked } : null })
  }
  const withdraw = useMutation({
    mutationFn: () => call(client.DELETE('/api/v1/households/{hid}/members/{mid}/exit', { params: { path } })),
    meta: { affects: exitKeys(household.id) },
  })

  // Whoever has to leave may only go earlier.
  const isFixed = isMe && member.exitSetByAdmin && household.me.role !== 'admin'
  const setBy = !member.exitSetByAdmin ? null : !isMe ? 'other' : isFixed ? 'you' : 'youAsAdmin'

  const staying = members.filter(
    (other) => other.id !== member.id && other.status === 'active' && (other.leftOn === null || other.leftOn > leftOn),
  )
  return (
    <>
      <p>{isMe ? t('exit.explain.you') : t('exit.explain.other', { name: member.name })}</p>
      {setBy && <p>{t(`exit.setByAdmin.${setBy}`)}</p>}
      <OpenTasks hid={household.id} memberId={member.id} />
      <Form onSubmit={() => save.mutate(undefined, { onSuccess: goOn })}>
        <TextField
          label={t('exit.leftOn')}
          hint={t(member.status === 'movedOut' ? 'exit.leftOnHintMovedOut' : 'exit.leftOnHint')}
          type="date"
          value={leftOn}
          min={member.joinedOn}
          max={isFixed ? member.leftOn! : '9999-12-31'}
          // What is on its way counts. Resetting it would also lose what follows after saving.
          readOnly={save.isPending}
          onChange={(event) => {
            setLeftOn(event.target.value)
            save.reset()
          }}
          required
        />
        {leftOn !== '' && staying.length === 0 && (
          <div role="status" className="notice warning">
            <p>
              <strong>{t('exit.last.title')}</strong>
            </p>
            <p>{t('exit.last.text')}</p>
          </div>
        )}
        <ExitError error={save.error} household={household} members={members} isMe={isMe} />
        <SubmitButton pending={save.isPending}>{t('common.save')}</SubmitButton>
      </Form>
      {member.leftOn !== null && member.status === 'active' && !isFixed && (
        <>
          <ErrorNotice error={withdraw.error} />
          <ConfirmButton
            label={t('exit.withdraw')}
            confirmLabel={t('exit.withdrawConfirm')}
            disabled={withdraw.isPending}
            onConfirm={() => withdraw.mutate(undefined, { onSuccess: () => navigate(`${base}/household`, { replace: true }) })}
          />
        </>
      )}
      {member.status === 'movedOut' && (
        <Link to={`${base}/members/${member.id}/settlement`}>{t('balances.settlement')}</Link>
      )}
    </>
  )
}

/** How many open tasks this person leaves behind; nothing if there are none. */
function OpenTasks({ hid, memberId }: { hid: string; memberId: string }) {
  return (
    <Loaded query={useQuery(tasksQuery(hid))}>
      {(tasks) => {
        const count = tasks.filter(({ assigneeId }) => assigneeId === memberId).length
        if (count === 0) return null
        return (
          <p>
            {count === 1 ? t('exit.tasks.one') : t('exit.tasks', { count: String(count) })}{' '}
            <Link to={`/h/${hid}/lists/tasks`}>{t('tasks.toList')}</Link>
          </p>
        )
      }}
    </Loaded>
  )
}

/** Explains what stands in the way and leads there. */
function ExitError({ error, household, members, isMe }: Omit<Props, 'member'> & { error: unknown }) {
  const details = error instanceof ApiError ? (error.details as { entries?: Entry[]; more?: boolean } | undefined) : undefined
  return (
    <>
      <ErrorNotice
        error={error}
        texts={{ LAST_ADMIN: t(isMe ? 'exit.lastAdmin.you' : 'exit.lastAdmin.other') }}
      />
      {hasCode(error, 'LAST_ADMIN') && (
        <Link to={`/h/${household.id}/household`} className="button">
          {t('exit.toMembers')}
        </Link>
      )}
      {hasCode(error, 'EXPENSES_AFTER_EXIT') && details?.entries && (
        <ul className="plates" aria-label={t('exit.expenses')}>
          {details.entries.map((entry) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              people={new People(members, household)}
              to={`/h/${household.id}/money/entries/${entry.id}`}
            />
          ))}
        </ul>
      )}
      {details?.more && <p>{t('exit.moreExpenses')}</p>}
    </>
  )
}
