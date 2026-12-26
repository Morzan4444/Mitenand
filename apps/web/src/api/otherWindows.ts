// All windows share the session cookie. After somebody signs in or out in one of them, a request
// from any other would run in the name of the new person.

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
