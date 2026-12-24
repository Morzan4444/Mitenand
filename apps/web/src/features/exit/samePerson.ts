import type { Member } from '../../api/queries'

/**
 * Whether two memberships belong to one person who moved out and back in. The server does not say
 * so; the name and the order in time are the best hint there is. The server decides in the end.
 */
export function isSamePerson(a: Member, b: Member): boolean {
  if (a.id === b.id) return true
  const follows = (first: Member, second: Member) => first.leftOn !== null && first.leftOn < second.joinedOn
  return a.name === b.name && (follows(a, b) || follows(b, a))
}
