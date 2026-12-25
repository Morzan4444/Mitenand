import { dueDates, type Rhythm } from '@wg-app/money'
import type { Template } from '../../api/money'
import { formatDay, t } from '../../i18n/de'

const weekday = new Intl.DateTimeFormat('de-CH', { weekday: 'long', timeZone: 'UTC' })
const dayAndMonth = new Intl.DateTimeFormat('de-CH', { day: 'numeric', month: 'long', timeZone: 'UTC' })

/** In plain words, to be used within a sentence: "jeden Monat am 1.". */
export function describeRhythm({ unit, interval }: Rhythm, startOn: string): string {
  const start = new Date(`${startOn}T00:00:00Z`)
  const day = start.getUTCDate()
  const on = unit === 'week' ? weekday.format(start) : unit === 'year' ? dayAndMonth.format(start) : `${day}.`
  const text = t(interval === 1 ? `rhythm.${unit}.one` : `rhythm.${unit}.many`, { interval: String(interval), on })
  const canBeShorter = (unit === 'month' && day > 28) || (unit === 'year' && startOn.endsWith('-02-29'))
  return canBeShorter ? `${text} ${t('rhythm.lastDay')}` : text
}

export const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The dates before today that a paused template has left out, as far as its present rhythm tells. */
export function missedDates({ rhythm, startOn, endOn, nextDueOn }: Template, today: string): string[] {
  if (!nextDueOn || nextDueOn >= today) return []
  const until = endOn !== null && endOn < today ? endOn : today
  // The rhythm may have changed since, but the first missed date is certain.
  const later = dueDates(rhythm, startOn, nextDueOn, until).filter((date) => date < today)
  return [nextDueOn, ...later]
}

export function pauseReason({ pausedReason, payerId, nextDueOn }: Template, nameOf: (id: string) => string): string {
  const reason =
    pausedReason === 'PAYER_LEFT'
      ? t('recurring.payerLeft', { name: nameOf(payerId) })
      : t(pausedReason === 'ENTRY_LIMIT' ? 'error.ENTRY_LIMIT' : 'recurring.splitInvalid')
  return nextDueOn ? `${reason} ${t('recurring.pausedSince', { date: formatDay(nextDueOn) })}` : reason
}
