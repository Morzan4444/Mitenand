import { Link } from 'react-router'
import { hasCode } from '../../api/client'
import type { Change } from '../../api/money'
import type { Household, Member } from '../../api/queries'
import { ErrorNotice } from '../../components/ErrorNotice'
import { SubmitButton } from '../../components/Form'
import { t } from '../../i18n/de'
import { ChangeItem } from './EntryPage'
import { FormEnd } from './FormEnd'
import { People } from './people'
import type { useEntryForm } from './useEntryForm'

interface Props {
  form: Pick<ReturnType<typeof useEntryForm>, 'save' | 'catchUp' | 'missed'>
  /** Something is still missing that the form already explains. */
  blocked?: boolean
  household: Household
  members: Member[]
}

/** The button to save an entry, and what to do if others were faster. */
export function EntryFormEnd({ form: { save, catchUp, missed }, blocked = false, household, members }: Props) {
  const deleted = hasCode(save.error, 'NOT_FOUND') || hasCode(catchUp.error, 'NOT_FOUND')
  return (
    <>
      {missed.length > 0 && <Missed changes={missed} household={household} members={members} />}
      <FormEnd>
        <ErrorNotice
          error={catchUp.error ?? save.error}
          texts={{ ENTRY_CHANGED: t('entry.changed'), NOT_FOUND: t('entry.deletedMeanwhile'), LIMIT_REACHED: t('error.ENTRY_LIMIT') }}
        />
        {hasCode(save.error, 'ENTRY_CHANGED') && !deleted ? (
          <button type="button" className="button primary" disabled={catchUp.isPending} onClick={() => catchUp.mutate()}>
            {t('entry.loadCurrent')}
          </button>
        ) : (
          <SubmitButton pending={save.isPending || blocked || deleted}>{t('common.save')}</SubmitButton>
        )}
        {deleted && (
          <Link to={`/h/${household.id}/money/deleted`} className="button">
            {t('bookings.deleted')}
          </Link>
        )}
      </FormEnd>
    </>
  )
}

/** What others have changed while this form was open. */
function Missed({ changes, household, members }: { changes: Change[]; household: Household; members: Member[] }) {
  const people = new People(members, household)
  return (
    <div role="status" className="notice">
      <p>{t('entry.merged')}</p>
      <ul className="history">
        {changes.map((change) => (
          <ChangeItem key={change.at} change={change} household={household} people={people} />
        ))}
      </ul>
    </div>
  )
}
