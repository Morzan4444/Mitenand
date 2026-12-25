const KEY = 'household'

/** Remembered on this device only. Without it, for example if storage is blocked, the first one opens. */
export const lastHousehold = {
  get: () => attempt(() => localStorage.getItem(KEY)),
  set: (id: string) => attempt(() => localStorage.setItem(KEY, id)),
  forget: () => attempt(() => localStorage.removeItem(KEY)),
}

function attempt<T>(action: () => T): T | null {
  try {
    return action()
  } catch {
    return null
  }
}
