const KEY = 'household'

/** Remembered on this device only. */
export const lastHousehold = {
  get: () => localStorage.getItem(KEY),
  set: (id: string) => localStorage.setItem(KEY, id),
  forget: () => localStorage.removeItem(KEY),
}
