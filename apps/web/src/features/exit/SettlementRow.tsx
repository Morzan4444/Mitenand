import type { Entry } from '../../api/money'
import { effectOn, explainEffect } from '../money/effect'
import { EntryRow } from '../money/EntryRow'
import type { People } from '../money/people'
import { formatDay } from '../../i18n/de'

/** One entry of a settlement: what it means for this person, so that the rows add up to the balance. */
export function SettlementRow({ entry, mid, people, to }: { entry: Entry; mid: string; people: People; to?: string }) {
  const { kind, description, date } = entry
  // The title of a payment says who paid whom, so its note is only here.
  const note = [explainEffect(mid, entry, people), kind === 'payment' && description, formatDay(date).replaceAll(' ', '\u00a0')]
  return (
    <EntryRow
      entry={entry}
      people={people}
      to={to}
      amount={people.signed(effectOn(mid, entry))}
      note={note.filter(Boolean).join(' · ')}
    />
  )
}
