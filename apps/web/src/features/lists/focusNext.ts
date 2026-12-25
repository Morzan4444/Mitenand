/** Before a row leaves its list: if it has the focus, moves it to the row that takes its place. */
export function focusNext(row: HTMLElement | null): void {
  if (!row?.contains(document.activeElement)) return
  const neighbour = row.nextElementSibling ?? row.previousElementSibling
  const next = neighbour?.querySelector<HTMLElement>('input') ?? row.closest('main')?.querySelector('h1')
  next?.focus({ preventScroll: next.tagName === 'H1' })
}
