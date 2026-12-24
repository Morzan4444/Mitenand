import { Link } from 'react-router'
import type { Template, Transfer } from '../../api/money'
import { formatDay, t } from '../../i18n/de'
import type { People } from '../money/people'

const SHOWN = 3

interface Props {
  transfers: Transfer[]
  templates: Template[]
  people: People
}

/** What this person has to do or can expect soon: own payments and the next automatic bookings. */
export function NextSteps({ transfers, templates, people }: Props) {
  const own = transfers.filter(({ fromId, toId }) => people.isMe(fromId) || people.isMe(toId))
  const due = templates
    .flatMap(({ id, description, amount, nextDueOn, pausedReason }) =>
      nextDueOn && !pausedReason ? [{ id, description, amount, nextDueOn }] : [],
    )
    .sort((a, b) => a.nextDueOn.localeCompare(b.nextDueOn))
    .slice(0, SHOWN)
  if (own.length + due.length === 0) return null
  return (
    <section className="stack" aria-labelledby="next">
      <h2 id="next">{t('home.next')}</h2>
      <ul className="plates">
        {own.map((transfer) => (
          <li key={`${transfer.fromId} ${transfer.toId}`}>
            <Link to="money" className="plate">
              <strong>{people.transfer(transfer)}</strong>
              <span>{t(people.isMe(transfer.fromId) ? 'home.pay' : 'home.expect')}</span>
            </Link>
          </li>
        ))}
        {due.map(({ id, description, amount, nextDueOn }) => (
          <li key={id}>
            <Link to="money/recurring" className="plate entry">
              <strong>{description}</strong>
              <span className="money">{people.money(amount)}</span>
              <span>{t('home.booked', { date: formatDay(nextDueOn) })}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
