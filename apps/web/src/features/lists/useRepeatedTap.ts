import { useRef, type MouseEvent, type PointerEvent } from 'react'

/** As long as a double click takes, like in ConfirmButton. */
const PAUSE_MS = 500
/** In pixels; less than half a row, so that a tap on the next row counts. */
const SAME_PLACE = 24

interface Tap {
  x: number
  y: number
  at: number
}

/**
 * When a checked item leaves its list, the next one moves to its place. The second tap of a double
 * tap would check that one too, so it is ignored. The keyboard is not affected.
 */
export function useRepeatedTap() {
  const tap = useRef<Tap>(undefined)
  const checked = useRef<Tap>(undefined)
  const isRepeated = useRef(false)
  return {
    /** To be called when a tap has checked or unchecked an item. */
    remember: () => void (checked.current = tap.current),
    /** For the element around the lists. */
    handlers: {
      onPointerDownCapture: ({ clientX: x, clientY: y }: PointerEvent) => {
        const last = checked.current
        const at = Date.now()
        isRepeated.current = last !== undefined && at - last.at < PAUSE_MS && Math.hypot(x - last.x, y - last.y) < SAME_PLACE
        tap.current = { x, y, at }
      },
      onClickCapture: (event: MouseEvent) => {
        // Pressing a key also causes a click, but one without a count.
        if (!isRepeated.current || event.detail === 0) return
        event.preventDefault()
        event.stopPropagation()
      },
    },
  }
}
