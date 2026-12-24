/**
 * Runs one job at a time. Users who wait take turns, so that a long queue of one person does not
 * hold up everybody else.
 */
export function createTurns() {
  let busy = false
  // Whoever comes first in the map is next.
  const queues = new Map<string, (() => void)[]>()

  function startNext(): void {
    const [next] = queues
    if (!next) {
      busy = false
      return
    }
    const [userId, [start, ...rest]] = next
    queues.delete(userId)
    if (rest.length > 0) queues.set(userId, rest)
    start!()
  }

  return async function takeTurns<T>(userId: string, job: () => Promise<T>): Promise<T> {
    if (busy) await new Promise<void>((start) => queues.set(userId, [...(queues.get(userId) ?? []), start]))
    busy = true
    try {
      return await job()
    } finally {
      startNext()
    }
  }
}
