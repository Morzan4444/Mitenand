import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState } from 'react'
import { call, client } from '../../api/client'
import { invitesQuery, refreshed, type Household, type Invite } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded } from '../../components/Loading'
import { formatMoment, t } from '../../i18n/de'

/** Only for admins; the server refuses the list to others. */
export function Invites({ household }: { household: Household }) {
  const queryClient = useQueryClient()
  const query = invitesQuery(household.id)
  const create = useMutation({
    mutationFn: () =>
      call(client.POST('/api/v1/households/{hid}/invites', { params: { path: { hid: household.id } } })),
    onSuccess: () => refreshed(queryClient, query.queryKey),
  })
  return (
    <section>
      <h2 id="invites">{t('invites.title')}</h2>
      <p>{t('invites.lead')}</p>
      <Loaded query={useQuery(query)}>
        {(invites) =>
          invites.length > 0 && (
            <ul className="plates" aria-labelledby="invites">
              {invites.map((invite) => (
                <InvitePlate key={invite.id} household={household} invite={invite} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <ErrorNotice error={create.error} texts={{ LIMIT_REACHED: t('invites.limit') }} />
      <button type="button" className="button" disabled={create.isPending} onClick={() => create.mutate()}>
        {t('invites.create')}
      </button>
    </section>
  )
}

function InvitePlate({ household, invite }: { household: Household; invite: Invite }) {
  const queryClient = useQueryClient()
  const id = useId()
  const link = `${window.location.origin}/invite/${invite.code}`
  const field = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState<boolean>()
  const revoke = useMutation({
    mutationFn: () => {
      const path = { hid: household.id, iid: invite.id }
      return call(client.DELETE('/api/v1/households/{hid}/invites/{iid}', { params: { path } }))
    },
    onSuccess: () => refreshed(queryClient, invitesQuery(household.id).queryKey),
  })

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      // Not allowed, or no HTTPS and therefore no clipboard.
      field.current?.select()
      setCopied(false)
    }
  }
  const share = () =>
    // Rejects when the person closes the dialog.
    navigator.share({ text: t('invites.shareText', { household: household.name }), url: link }).catch(() => {})

  return (
    <li className="plate">
      <label htmlFor={id} className="visually-hidden">
        {t('invites.link')}
      </label>
      <input id={id} ref={field} readOnly value={link} onFocus={(event) => event.target.select()} />
      <span>{t('invites.validUntil', { date: formatMoment(invite.expiresAt, household.timezone) })}</span>
      <div className="actions">
        <button type="button" className="button primary" onClick={() => void copy()}>
          {t('invites.copy')}
        </button>
        {'share' in navigator && (
          <button type="button" className="button" onClick={() => void share()}>
            {t('invites.share')}
          </button>
        )}
        <ConfirmButton
          label={t('invites.revoke')}
          confirmLabel={t('invites.revokeConfirm')}
          disabled={revoke.isPending}
          onConfirm={() => revoke.mutate()}
        />
      </div>
      <p role="status" className="field-hint">
        {copied !== undefined && t(copied ? 'invites.copied' : 'invites.copyFailed')}
      </p>
      <ErrorNotice error={revoke.error} />
    </li>
  )
}
