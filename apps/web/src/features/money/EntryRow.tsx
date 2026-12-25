import { Link } from 'react-router'
import type { Entry } from '../../api/money'
import { formatDay, t } from '../../i18n/de'
import type { People } from './people'

export function entryTitle({ kind, description, payerId, toId, direction }: Entry, people: People): string {
  if (kind === 'payment') return people.payment(payerId, toId!)
  if (kind === 'writeOff') return people.say(direction === 'debt' ? 'writeOff.debt' : 'writeOff.credit', payerId)
  return description
}

interface Props {
  entry: Entry
  people: People
  /** Without a link for people who moved out and only see their settlement. */
  to?: string | undefined
  /** Replaces who paid and when. */
  note?: string
  /** Replaces the whole amount. */
  amount?: string
}

/** One entry in a list. */
export function EntryRow({ entry, people, to, note, amount }: Props) {
  const { kind, date, payerId, description } = entry
  const who = kind === 'expense' ? people.say('entry.paid', payerId) : kind === 'payment' && description ? description : t(`entry.${kind}`)
  const content = (
    <>
      <strong>{entryTitle(entry, people)}</strong>
      <span className="money">{amount ?? people.money(entry.amount)}</span>
      <span>{note ?? `${who} · ${formatDay(date)}`}</span>
    </>
  )
  return <li>{to ? <Link to={to} className="plate entry">{content}</Link> : <div className="plate entry">{content}</div>}</li>
}
