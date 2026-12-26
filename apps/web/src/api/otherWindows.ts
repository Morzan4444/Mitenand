import { newId } from './client'

// All windows share the session cookie. After somebody signs in or out in one of them, a request
// from any other would run in the name of the new person.

/**
 * A random id for the session of this browser, in localStorage; there is none while nobody is signed
 * in. Messages between windows can arrive late, but this changes at once: if it is no longer the
 * same, an answer about who is signed in is from before.
 */
export const sessionMark = {
  get: () => attempt(() => localStorage.getItem(MARK)),
  /** Somebody has signed in. */
  renew: () => attempt(() => localStorage.setItem(MARK, newId())),
  /** For a session that began without one. */
  ensure: () => void (sessionMark.get() ?? sessionMark.renew()),
  /** Nobody is signed in any more. */
  remove: () => attempt(() => localStorage.removeItem(MARK)),
}
const MARK = 'session'

/** localStorage throws if it is full or blocked. Then nothing else is stored there either. */
function attempt<T>(action: () => T): T | undefined {
  try {
    return action()
  } catch {
    return undefined
  }
}

const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('session') : undefined

/** Says only that the session is a different one, not whose. The sending window does not hear it. */
export const tellOtherWindows = () => channel?.postMessage('changed')

/** Somebody has signed out on purpose; the end of a session alone does not count. */
export interface SignOut {
  user: string
  /** A window that was suspended hears of it only later, when somebody may have signed in again. */
  at: number
}
export const tellSignedOut = (signOut: SignOut) => channel?.postMessage({ signedOut: signOut })
const onSignOut = new Set<(signOut: SignOut) => void>()
export const onSignOutInOtherWindow = (listener: (signOut: SignOut) => void) => void onSignOut.add(listener)
channel?.addEventListener('message', ({ data }: MessageEvent<{ signedOut?: SignOut }>) => {
  const { signedOut } = data
  if (signedOut) onSignOut.forEach((listener) => listener(signedOut))
})

export function onChangeInOtherWindow(listener: () => void): void {
  if (!channel) return
  channel.onmessage = ({ data }) => {
    if (data === 'changed') listener()
  }
}
