/**
 * For localStorage, which throws if it is full or blocked, and for what was read from there: does
 * without if it fails.
 */
export function attempt<T>(action: () => T): T | undefined {
  try {
    return action()
  } catch {
    return undefined
  }
}
