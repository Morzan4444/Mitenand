import { newId } from '../../api/client'
import { PREFIX } from './deviceStore'

const KEY = `${PREFIX}sender`
/** Longer than one request may take, see outbox.ts. */
const LEASE_MS = 30_000
/** So that two windows that begin at the same moment notice each other. */
const PAUSE_MS = 50

/**
 * Only one window sends at a time, because the order matters. `send` gets a function that says
 * whether it is still this one's turn, to be asked before every request.
 * Returns 'busy' if another window is sending.
 */
export async function onlyOneWindow<T>(send: (isMyTurn: () => boolean) => Promise<T>): Promise<T | 'busy'> {
  if ('locks' in navigator) return navigator.locks.request(KEY, async () => send(() => true))
  // Without HTTPS, as on a home server in the local network, there are no locks.
  const lease = new Lease()
  if (!(await lease.take())) return 'busy'
  window.addEventListener('pagehide', lease.release)
  try {
    return await send(lease.renew)
  } finally {
    window.removeEventListener('pagehide', lease.release)
    lease.release()
  }
}

/** A note in localStorage about who is sending. It ends by itself in case the window is closed. */
class Lease {
  readonly #id = newId()

  async take(): Promise<boolean> {
    const holder = this.#holder()
    if (holder !== undefined && holder !== this.#id) return false
    // Without storage, windows share no changes either.
    if (!this.#write()) return true
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS))
    return this.#holder() === this.#id
  }
  readonly renew = (): boolean => {
    const holder = this.#holder()
    if (holder === this.#id) this.#write()
    return holder === this.#id || !this.#canWrite
  }
  readonly release = (): void => {
    if (this.#holder() === this.#id) localStorage.removeItem(KEY)
  }

  #canWrite = true
  #write(): boolean {
    try {
      localStorage.setItem(KEY, JSON.stringify({ id: this.#id, until: Date.now() + LEASE_MS }))
    } catch {
      this.#canWrite = false
    }
    return this.#canWrite
  }
  #holder(): string | undefined {
    try {
      const { id, until } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { id?: unknown; until?: unknown }
      const left = Number(until) - Date.now()
      // More than that is only possible if the clock was changed.
      return typeof id === 'string' && left > 0 && left <= LEASE_MS ? id : undefined
    } catch {
      return undefined
    }
  }
}
