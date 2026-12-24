import { MoneyError } from './split.ts'

const MAX_INTERVAL = 120

/** `interval` is a whole number from 1 to 120. */
export type Rhythm = { unit: 'week' | 'month' | 'year'; interval: number }

/**
 * Due calendar days (YYYY-MM-DD) up to and including `until`: those after `after`,
 * or all from `start` on if `after` is null.
 */
export function dueDates(rhythm: Rhythm, start: string, after: string | null, until: string): string[] {
  assertInterval(rhythm)
  const dates: string[] = []
  for (let n = 0; ; n++) {
    const date = occurrence(rhythm, start, n)
    if (date > until) return dates
    if (after === null || date > after) dates.push(date)
  }
}

/** The first due calendar day after `after`, or `start` itself if `after` is null. */
export function nextDueDate(rhythm: Rhythm, start: string, after: string | null): string {
  assertInterval(rhythm)
  for (let n = 0; ; n++) {
    const date = occurrence(rhythm, start, n)
    if (after === null || date > after) return date
  }
}

function assertInterval({ interval }: Rhythm): void {
  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) {
    throw new MoneyError('INVALID_INTERVAL', `Das Intervall muss eine ganze Zahl von 1 bis ${MAX_INTERVAL} sein.`)
  }
}

// Always counted from `start`, so that a shortened month does not shift later dates.
// UTC only serves as a calendar without time zone or daylight saving.
function occurrence({ unit, interval }: Rhythm, start: string, n: number): string {
  const [year, month, day] = start.split('-').map(Number) as [number, number, number]
  if (unit === 'week') return isoDay(Date.UTC(year, month - 1, day + 7 * interval * n))

  const monthIndex = month - 1 + (unit === 'year' ? 12 : 1) * interval * n
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  return isoDay(Date.UTC(year, monthIndex, Math.min(day, lastDay)))
}

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10)
