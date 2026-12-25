import { formatDay, t } from '../i18n/de'
import type { Member } from './queries'

type Stay = Pick<Member, 'joinedOn' | 'leftOn' | 'status'>

/**
 * Two people can have the same name, and whoever came back has several memberships with different
 * balances. Only where a name occurs more than once, it says which one is meant.
 */
export function withDistinctNames<T extends { id: string; name: string }>(
  members: T[],
  stayOf: (member: T) => Stay | undefined,
): T[] {
  const sameName = ({ name }: T) => members.filter((other) => other.name === name)
  const describe = (member: T): string => {
    const stay = stayOf(member)
    const others = sameName(member).filter(({ id }) => id !== member.id)
    if (!stay || others.length === 0) return ''
    if (stay.status !== 'active' && stay.leftOn) return t('name.until', { date: formatDay(stay.leftOn) })
    // Whoever lives here is the one that everybody means by the name.
    if (others.every((other) => stayOf(other)?.status !== 'active')) return ''
    return t('name.since', { date: formatDay(stay.joinedOn) })
  }
  const labels = new Map(members.map((member) => [member.id, describe(member)]))
  return members.map((member) => {
    const label = labels.get(member.id)!
    if (label === '') return member
    const same = sameName(member).filter(({ id }) => labels.get(id) === label).map(({ id }) => id).sort()
    const number = same.length > 1 ? `, ${t('name.number', { number: String(same.indexOf(member.id) + 1) })}` : ''
    return { ...member, name: `${member.name} (${label}${number})` }
  })
}
