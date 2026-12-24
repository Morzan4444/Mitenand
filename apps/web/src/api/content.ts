/** The same for the same content, whatever the order of keys and lists. */
function canonical(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value.trim())
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join()}]`
  if (typeof value !== 'object' || value === null) return String(value)
  const fields = Object.entries(value).filter(([, field]) => field !== undefined)
  return `{${fields.map(([key, field]) => `${key}:${canonical(field)}`).sort().join()}}`
}

/** Compares what was sent with what is stored: the database returns objects in an order of its own. */
export const sameContent = (a: unknown, b: unknown) => canonical(a) === canonical(b)

/**
 * What to send when a form is saved: only what differs from the state it was opened with, because
 * more would overwrite what somebody else has changed since. A field that was sent once stays in
 * every further request: if an answer got lost, nobody knows which value is stored.
 */
export class Changes<T extends object> {
  #base: T
  readonly #sent = new Set<keyof T>()

  constructor(base: T) {
    this.#base = base
  }

  toSend(values: T): Partial<T> {
    const keys = Object.keys(values) as (keyof T)[]
    keys.filter((key) => !sameContent(values[key], this.#base[key])).forEach((key) => this.#sent.add(key))
    return Object.fromEntries(keys.filter((key) => this.#sent.has(key)).map((key) => [key, values[key]])) as Partial<T>
  }

  /** The form stays open after it was saved. */
  saved(values: T): void {
    this.#base = values
    this.#sent.clear()
  }
}
