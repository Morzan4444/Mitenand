import type { Member } from '../../api/queries'

/** The calendar day (YYYY-MM-DD) in the time zone of the household, whatever the device says. */
export function todayIn(timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date())
    .map(({ type, value }) => [type, value])
  const { year, month, day } = Object.fromEntries(parts) as Record<string, string>
  return `${year}-${month}-${day}`
}

export const livesHereOn = ({ joinedOn, leftOn }: Member, date: string) =>
  joinedOn <= date && (leftOn === null || date <= leftOn)

/** Who can take part in an expense of that day. A closed settlement must not change any more. */
export const residentsOn = (members: Member[], date: string) =>
  members.filter((member) => member.status !== 'closed' && livesHereOn(member, date))
