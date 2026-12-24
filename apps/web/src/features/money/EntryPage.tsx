import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router'
import { call, client, hasCode } from '../../api/client'
import { entriesChanged, entryQuery, historyQuery, photosChanged, type Change, type Entry } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded } from '../../components/Loading'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { formatDay, formatMoment, t } from '../../i18n/de'
import { useHousehold } from '../household/HouseholdLayout'
import { entryTitle } from './EntryRow'
import { describeChange } from './history'
import { People } from './people'
import { PhotoList, PhotoPicker, usePhotos } from './photos'
import { Receipts } from './Receipts'

export function EntryPage() {
  const household = useHousehold()
  const { eid = '' } = useParams()
  const members = useQuery(membersQuery(household.id))
  const entry = useQuery(entryQuery(household.id, eid))
  return (
    <Loaded fullPage query={members}>
      {(list) => (
        <Loaded fullPage query={entry}>
          {(data) => <EntryDetails key={data.id} household={household} members={list} entry={data} />}
        </Loaded>
      )}
    </Loaded>
  )
}

function EntryDetails({ household, members, entry }: { household: Household; members: Member[]; entry: Entry }) {
  const people = new People(members, household)
  const involved = [entry.payerId, entry.toId, ...entry.shares.map((share) => share.memberId)]
  const closed = members.find(({ id, status }) => status === 'closed' && involved.includes(id))
  const editable = !entry.deletedAt && !closed
  return (
    <Page title={entryTitle(entry, people)} eyebrow={t(`entry.${entry.kind}`)} back={`/h/${household.id}/money`}>
      <p className="amount-large money">{people.money(entry.amount)}</p>
      {entry.deletedAt && (
        <Notice>
          {people.say('entry.deletedBy', entry.deletedBy ?? '', { at: formatMoment(entry.deletedAt, household.timezone) })}
        </Notice>
      )}
      {!entry.deletedAt && closed && <Notice>{t('entry.locked', { name: closed.name })}</Notice>}
      <div className="sections">
        <section>
          <Facts entry={entry} people={people} />
          {entry.shares.length > 0 && <Shares entry={entry} people={people} />}
          {editable && <EntryActions household={household} entry={entry} />}
        </section>
        {entry.kind === 'expense' && !entry.deletedAt && (
          <EntryPhotos hid={household.id} entry={entry} editable={editable} />
        )}
        <History household={household} entry={entry} people={people} />
      </div>
    </Page>
  )
}

function Facts({ entry, people }: { entry: Entry; people: People }) {
  const { kind, date, payerId, toId, description } = entry
  const facts: [string, string][] = [[t('expense.date'), formatDay(date)]]
  if (kind === 'payment') {
    facts.push([t('payment.from'), people.name(payerId)], [t('payment.to'), people.name(toId!)])
    if (description) facts.push([t('payment.note'), description])
  } else {
    facts.push([t(kind === 'expense' ? 'expense.payer' : 'writeOff.of'), people.name(payerId)])
  }
  return (
    <dl className="facts">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Shares({ entry: { kind, direction, shares, split }, people }: { entry: Entry; people: People }) {
  const title = kind === 'expense' ? 'shares.title' : direction === 'debt' ? 'shares.takenOver' : 'shares.given'
  return (
    <>
      <h2 id="shares">{t(title)}</h2>
      <ul className="plates" aria-labelledby="shares">
        {shares.map(({ memberId, amount }) => {
          const weight = split?.mode === 'weights' && split.weights.find((w) => w.memberId === memberId)?.weight
          return (
            <li key={memberId} className="plate entry">
              <strong>{people.name(memberId)}</strong>
              <span className="money">{people.money(amount)}</span>
              {weight && <span>{weight === 1 ? t('shares.weight.one') : t('shares.weight', { weight: String(weight) })}</span>}
            </li>
          )
        })}
      </ul>
    </>
  )
}

function EntryActions({ household, entry }: { household: Household; entry: Entry }) {
  const hid = household.id
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const remove = useMutation({
    mutationFn: () => {
      const params = { path: { hid, id: entry.id }, query: { version: entry.version } }
      return call(client.DELETE('/api/v1/households/{hid}/entries/{id}', { params }))
    },
    onSuccess: () => {
      void entriesChanged(queryClient, hid)
      return navigate(`/h/${hid}/money`)
    },
    onError: (error) => {
      // Shows what others have done in the meantime, or that an earlier attempt did work.
      if (hasCode(error, 'ENTRY_CHANGED') || hasCode(error, 'NOT_FOUND')) return entriesChanged(queryClient, hid)
    },
  })
  if (entry.kind === 'writeOff' && household.me.role !== 'admin') return <p>{t('writeOff.adminsDelete')}</p>
  return (
    <>
      <ErrorNotice error={remove.error} texts={{ ENTRY_CHANGED: t('entry.changedBeforeDelete') }} />
      <div className="actions">
        {entry.kind !== 'writeOff' && (
          <Link to="edit" className="button">
            {t('common.edit')}
          </Link>
        )}
        <ConfirmButton
          label={t('common.delete')}
          confirmLabel={t('common.deleteConfirm')}
          disabled={remove.isPending}
          onConfirm={() => remove.mutate()}
        />
      </div>
    </>
  )
}

function EntryPhotos({ hid, entry, editable }: { hid: string; entry: Entry; editable: boolean }) {
  const queryClient = useQueryClient()
  const photos = usePhotos(hid, () => photosChanged(queryClient, hid))
  // Once uploaded, a photo belongs to the receipts above.
  const open = { ...photos, photos: photos.photos.filter(({ status }) => status !== 'done') }
  return (
    <section>
      <h2>{t('photos.title')}</h2>
      {entry.receiptIds.length > 0 && <Receipts hid={hid} entry={entry} editable={editable} />}
      {entry.receiptIds.length === 0 && open.photos.length === 0 && <p>{t('photos.none')}</p>}
      <PhotoList photos={open} entryId={entry.id} />
      {editable && <PhotoPicker onPick={(files) => void photos.upload(entry.id, photos.add(files))} />}
    </section>
  )
}

function History({ household, entry, people }: { household: Household; entry: Entry; people: People }) {
  const query = useQuery(historyQuery(household.id, entry.id))
  const at = formatMoment(entry.createdAt, household.timezone)
  return (
    <section>
      <h2 id="history">{t('history.title')}</h2>
      <Loaded query={query}>
        {(changes) => (
          <ul className="history" aria-labelledby="history">
            <li>
              <p>
                {entry.createdBy === null
                  ? t('history.automatic', { at })
                  : people.say('history.created', entry.createdBy, { at })}
              </p>
            </li>
            {changes.map((change) => (
              <ChangeItem key={change.at} change={change} household={household} people={people} />
            ))}
          </ul>
        )}
      </Loaded>
    </section>
  )
}

/** One item of the history: who and when, then what. */
export function ChangeItem({ change, household, people }: { change: Change; household: Household; people: People }) {
  const { actorId, at, before, after } = change
  const values = { at: formatMoment(at, household.timezone) }
  return (
    <li>
      <p>{people.say(after ? 'history.changed' : 'history.deleted', actorId ?? '', values)}</p>
      {after && (
        <ul>
          {describeChange(before, after, people).map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
    </li>
  )
}
