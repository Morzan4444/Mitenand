import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { call, client } from '../../api/client'
import { Changes } from '../../api/content'
import { householdsQuery, membersQuery, refreshed, type Household, type Member } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { SelectField, TextField } from '../../components/Field'
import { Form, SubmitButton } from '../../components/Form'
import { formatDay, t } from '../../i18n/de'

interface Props {
  household: Household
  members: Member[]
  /** An admin has become an ordinary member. */
  onLinksRevoked: () => void
}

export function Members({ household, members, onLinksRevoked }: Props) {
  const current = members.filter(({ status }) => status === 'active')
  const former = members.filter(({ status }) => status !== 'active')
  return (
    <section>
      <h2 id="members">{t('members.title')}</h2>
      <ul className="plates" aria-labelledby="members">
        {current.map((member) => (
          <MemberPlate key={member.id} household={household} member={member} onLinksRevoked={onLinksRevoked} />
        ))}
      </ul>
      {former.length > 0 && (
        <>
          <h3 id="former">{t('members.former')}</h3>
          <ul className="plates" aria-labelledby="former">
            {former.map(({ id, name, leftOn }) => (
              <li key={id} className="plate">
                <strong>{name}</strong>
                {/* The name says it already where it has to be told apart from another one. */}
                {leftOn && !name.includes(formatDay(leftOn)) && <span>{t('members.until', { date: formatDay(leftOn) })}</span>}
                <Link
                  to={`/h/${household.id}/members/${id}/settlement`}
                  aria-label={t('settlement.title.other', { name })}
                >
                  {t('balances.settlement')}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

function MemberPlate({ household, member, onLinksRevoked }: Omit<Props, 'members'> & { member: Member }) {
  const [editing, setEditing] = useState<boolean>()
  const { id, name, role, joinedOn, leftOn } = member
  const isMe = id === household.me.id
  const notes = [
    isMe && t('members.you'),
    role === 'admin' && t('members.role.admin'),
    t('members.since', { date: formatDay(joinedOn) }),
    leftOn && t('members.leaves', { date: formatDay(leftOn) }),
  ]
  return (
    <li className="plate">
      <strong>{name}</strong>
      <span>{notes.filter(Boolean).join(' · ')}</span>
      {household.me.role === 'admin' && !editing && (
        <button
          type="button"
          className="button quiet"
          aria-label={t('members.edit', { name })}
          // The focus returns here after editing.
          autoFocus={editing === false}
          onClick={() => setEditing(true)}
        >
          {t('common.edit')}
        </button>
      )}
      {(isMe || household.me.role === 'admin') && !editing && (
        <Link
          to={`/h/${household.id}/members/${id}/exit`}
          aria-label={isMe ? t('exit.title.you') : t('exit.title.other', { name })}
        >
          {t('exit.link')}
        </Link>
      )}
      {editing && (
        <MemberForm
          household={household}
          member={member}
          onLinksRevoked={onLinksRevoked}
          onClose={() => setEditing(false)}
        />
      )}
    </li>
  )
}

type Values = Pick<Member, 'role' | 'joinedOn'>

interface FormProps extends Omit<Props, 'members'> {
  member: Member
  onClose: () => void
}

function MemberForm({ household, member, onLinksRevoked, onClose }: FormProps) {
  const queryClient = useQueryClient()
  // What the fields show, whatever others change meanwhile.
  const [opened] = useState<Values>({ role: member.role, joinedOn: member.joinedOn })
  const [changes] = useState(() => new Changes(opened))
  const update = useMutation({
    mutationFn: async (values: Values) => {
      const body = changes.toSend(values)
      if (Object.keys(body).length === 0) return
      const path = { hid: household.id, mid: member.id }
      await call(client.PATCH('/api/v1/households/{hid}/members/{mid}', { params: { path }, body }))
    },
    onSuccess: async (_, { role }) => {
      if (opened.role === 'admin' && role === 'member') onLinksRevoked()
      // The own role is part of the list of households.
      await refreshed(queryClient, membersQuery(household.id).queryKey, householdsQuery.queryKey)
    },
  })
  return (
    <Form
      onSubmit={({ role, joinedOn = '' }) =>
        // Not if this form was closed in the meantime: another one may be open in its place.
        update.mutate({ role: role as Member['role'], joinedOn }, { onSuccess: onClose })
      }
    >
      <SelectField label={t('members.role')} hint={t('members.roleHint')} name="role" defaultValue={opened.role} autoFocus>
        <option value="member">{t('members.role.member')}</option>
        <option value="admin">{t('members.role.admin')}</option>
      </SelectField>
      <TextField
        label={t('members.joinedOn')}
        name="joinedOn"
        type="date"
        defaultValue={opened.joinedOn}
        min="1900-01-01"
        max={member.leftOn ?? '9999-12-31'}
        required
      />
      <ErrorNotice error={update.error} />
      <div className="actions">
        <SubmitButton pending={update.isPending}>{t('common.save')}</SubmitButton>
        <button type="button" className="button" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </Form>
  )
}
