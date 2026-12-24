/**
 * Only what differs from `before`. Sending more would overwrite what somebody else has changed
 * since the form was opened.
 */
export function changedFields<T extends object>(before: T, after: T): Partial<T> {
  const changed = (Object.keys(after) as (keyof T)[]).filter((key) => after[key] !== before[key])
  return Object.fromEntries(changed.map((key) => [key, after[key]])) as Partial<T>
}
