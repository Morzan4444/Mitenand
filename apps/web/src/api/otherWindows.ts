// All windows share the session cookie. After somebody signs in or out in one of them, a request
// from any other would run in the name of the new person.

const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('session') : undefined

/** Says only that the session is a different one, not whose. The sending window does not hear it. */
export const tellOtherWindows = () => channel?.postMessage('changed')

export function onChangeInOtherWindow(listener: () => void): void {
  if (channel) channel.onmessage = listener
}
