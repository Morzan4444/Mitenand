// All windows share the session cookie. After somebody signs in or out in one of them, a request
// from any other would run in the name of the new person.

const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('session') : undefined

/** Says only that the session is a different one, not whose. The sending window does not hear it. */
export const tellOtherWindows = () => channel?.postMessage('changed')

/** Somebody has signed out on purpose; the end of a session alone does not count. */
export const tellSignedOut = () => channel?.postMessage('signedOut')
const onSignOut = new Set<() => void>()
export const onSignOutInOtherWindow = (listener: () => void) => void onSignOut.add(listener)
channel?.addEventListener('message', ({ data }) => {
  if (data === 'signedOut') onSignOut.forEach((listener) => listener())
})

export function onChangeInOtherWindow(listener: () => void): void {
  if (channel) channel.onmessage = listener
}
