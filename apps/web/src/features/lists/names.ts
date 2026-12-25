/** As much as fits in the description of an expense. */
const MAX_LENGTH = 200
const MORE = ' …'

/** "Milch, Brot", cut after a whole name if there are too many. A single name always fits. */
export function joinNames(names: string[]): string {
  const all = names.join(', ')
  if (all.length <= MAX_LENGTH) return all
  let text = ''
  for (const name of names) {
    const longer = text ? `${text}, ${name}` : name
    if (longer.length + MORE.length > MAX_LENGTH) break
    text = longer
  }
  return text + MORE
}
