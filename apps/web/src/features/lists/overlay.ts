import type { ListItem } from '../../api/lists'

export type { ListItem }

/** One change to the shopping list, made on this device `at` a time by its clock. */
export type Operation = { opId: string; at: number } & Change
export type Change =
  /** `checked` only for one that failed: it was checked before anybody knew. */
  | { kind: 'add'; id: string; name: string; quantity: string | null; checked?: boolean }
  | { kind: 'change'; id: string; changes: ItemChanges }
  | { kind: 'remove'; ids: string[] }

export interface ItemChanges {
  name?: string
  quantity?: string | null
  checked?: boolean
}

/** The list as the server knows it, with everything that it has not confirmed yet. */
export function overlay(items: ListItem[], pending: Operation[]): ListItem[] {
  const list = new Map(items.map((item) => [item.id, item]))
  // The clock of the device may be wrong. What was just done still comes after everything else.
  const next = (at: number, times: (string | null)[]) => {
    const latest = Math.max(...times.map((time) => (time ? Date.parse(time) : 0)), 0)
    return new Date(at > latest ? at : latest + 1).toISOString()
  }

  for (const operation of pending) {
    if (operation.kind === 'remove') {
      operation.ids.forEach((id) => list.delete(id))
    } else if (operation.kind === 'add') {
      const { id, name, quantity, at } = operation
      if (list.has(id)) continue
      const createdAt = next(at, [...list.values()].map((item) => item.createdAt))
      list.set(id, { id, name, quantity, createdAt, checkedAt: null })
    } else {
      const item = list.get(operation.id)
      if (!item) continue
      const { checked, ...content } = operation.changes
      const now = () => next(operation.at, [...list.values()].map(({ checkedAt }) => checkedAt))
      const checkedAt = checked === undefined ? item.checkedAt : checked ? (item.checkedAt ?? now()) : null
      list.set(item.id, { ...item, ...content, checkedAt })
    }
  }
  return [...list.values()].sort(inOrder)
}

/** Like the server: open ones as they were added, then checked ones, the latest first. */
function inOrder(a: ListItem, b: ListItem): number {
  if (a.checkedAt !== b.checkedAt) {
    if (!a.checkedAt) return -1
    if (!b.checkedAt) return 1
    return a.checkedAt > b.checkedAt ? -1 : 1
  }
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return 0
}
