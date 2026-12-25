import { useMutation, useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { call, client } from '../../api/client'
import { entryKeys, entryQuery, historyQuery, type Change, type Entry } from '../../api/money'
import { membersQuery, type Household, type Member } from '../../api/queries'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ErrorNotice } from '../../components/ErrorNotice'
import { Loaded } from '../../components/Loading'
import { Notice } from '../../components/Notice'
import { Page } from '../../components/Page'
import { formatDay, formatMoment, t } from '../../i18n/de'
import { useJustSaved } from '../../useJustSaved'
import { useHousehold } from '../household/HouseholdLayout'
import { entryTitle } from './EntryRow'
import { describeChange } from './history'
import { People } from './people'
import { preparePhotos } from './photoQueue'
import { PhotoList, PhotoPicker, usePhotoQueue } from './photos'
import { Receipts } from './Receipts'

export function EntryPage() {
  const household = useHousehold()
  const { eid = '' } = useParams()
  const members = useQuery(membersQuery(household.id))
  const entry = useQuery(entryQuery(household.id, eid))
  // Here, because the details can disappear for a moment while the entry is loaded again.
  const saved = useJustSaved()
  return (
    <Loaded fullPage query={members}>
      {(list) => (
        <Loaded fullPage query={entry}>
          {(data) => <EntryDetails key={data.id} household={household} members={list} entry={data} saved={saved} />}
        </Loaded>
      )}
    </Loaded>
  )
}

interface DetailsProps {
  household: Household
  members: Member[]
  entry: Entry
  saved: boolean
}

function EntryDetails({ household, members, entry, saved }: DetailsProps) {
  const people = new People(members, household)
  const involved = [entry.payerId, entry.toId, ...entry.shares.map((share) => share.memberId)]
  const closed = members.find(({ id, status }) => status === 'closed' && involved.includes(id))
  const editable = !entry.deletedAt && !closed
  return (
    <Page title={entryTitle(entry, people)} eyebrow={t(`entry.${entry.kind}`)} back={`/h/${household.id}/money`}>
      {saved && <Saved entryId={entry.id} />}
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

/** After saving a new expense, while its photos are still on their way. */
function Saved({ entryId }: { entryId: string }) {
  const photos = usePhotoQueue().items.filter((item) => item.entryId === entryId)
  const failed = photos.some(({ status }) => status === 'failed')
  return (
    <Notice>
      {t('expense.saved')} {photos.length > 0 && t(failed ? 'expense.saved.failed' : 'expense.saved.uploading')}
    </Notice>
  )
}

export function Facts({ entry, people }: { entry: Entry; people: People }) {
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

export function Shares({ entry: { kind, direction, shares, split }, people }: { entry: Entry; people: People }) {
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
  if (entry.kind === 'writeOff' && household.me.role !== 'admin') return <p>{t('writeOff.adminsDelete')}</p>
  return (
    <DeleteEntry hid={household.id} entry={entry} next={`/h/${household.id}/money`}>
      {entry.kind !== 'writeOff' && (
        <Link to="edit" className="button">
          {t('common.edit')}
        </Link>
      )}
    </DeleteEntry>
  )
}

interface DeleteProps {
  hid: string
  entry: Entry
  /** Where to go afterwards. */
  next: string
  /** Other actions next to it. */
  children?: ReactNode
}

export function DeleteEntry({ hid, entry, next, children }: DeleteProps) {
  const navigate = useNavigate()
  const remove = useMutation({
    mutationFn: () => {
      const params = { path: { hid, id: entry.id }, query: { version: entry.version } }
      return call(client.DELETE('/api/v1/households/{hid}/entries/{id}', { params }))
    },
    meta: { affects: entryKeys(hid) },
  })
  return (
    <>
      <ErrorNotice error={remove.error} texts={{ ENTRY_CHANGED: t('entry.changedBeforeDelete') }} />
      <div className="actions">
        {children}
        <ConfirmButton
          label={t('common.delete')}
          confirmLabel={t('common.deleteConfirm')}
          disabled={remove.isPending}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate(next) })}
        />
      </div>
    </>
  )
}

function EntryPhotos({ hid, entry, editable }: { hid: string; entry: Entry; editable: boolean }) {
  const { queue, items } = usePhotoQueue()
  // Once it has arrived, a photo is one of the receipts.
  const open = items.filter(({ id, entryId }) => entryId === entry.id && !entry.receiptIds.includes(id))
  return (
    <section>
      <h2>{t('photos.title')}</h2>
      {entry.receiptIds.length > 0 && <Receipts hid={hid} entry={entry} editable={editable} />}
      {entry.receiptIds.length === 0 && open.length === 0 && <p>{t('photos.none')}</p>}
      <PhotoList photos={open} onRemove={queue.remove} onRetry={queue.retry} />
      {editable && <PhotoPicker onPick={(files) => queue.send({ hid, entryId: entry.id, title: entry.description }, preparePhotos(files))} />}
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
