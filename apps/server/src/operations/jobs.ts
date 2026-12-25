import { setTimeout as sleep } from 'node:timers/promises'
import { deleteExpired } from '../auth/service.js'
import { LOCKS } from '../db/locks.js'
import { loggable } from '../errors.js'
import { deleteUnusedHouseholds } from '../households/unused.js'
import { sendPendingMails, type MailDeps } from '../mail/outbox.js'
import { removeOrphanedFiles } from '../receipts/store.js'
import { recountStorage } from '../receipts/usage.js'
import { bookDueExpenses } from '../recurring/service.js'
import { purgeRemovedItems } from '../shopping/service.js'
import { cleanUpInactive } from './inactivity.js'
import { warnOperators } from './limits.js'
import { SECOND, MINUTE, DAY } from '../units.js'

/**
 * A job must cope with being repeated: every server keeps its own count of `everyMs`, and starts
 * from the beginning after a restart. A long job should stop early once `signal` is aborted.
 */
export interface Job {
  name: string
  /** Shortest time between two successful runs; 0 for every tick. A failed run is repeated at the next tick. */
  everyMs: number
  run: (deps: MailDeps, signal: AbortSignal) => Promise<unknown>
}

/** Runs its jobs one after the other, at every tick. Runners do not wait for each other. */
export interface Runner {
  /** Advisory lock that keeps other servers from doing the same at the same time. */
  lock: number
  tickMs: number
  jobs: Job[]
}

export const RUNNERS: Runner[] = [
  {
    lock: LOCKS.jobs,
    tickMs: MINUTE,
    jobs: [
      { name: 'bookDueExpenses', everyMs: 0, run: bookDueExpenses },
      { name: 'deleteExpired', everyMs: 60 * MINUTE, run: deleteExpired },
      { name: 'warnOperators', everyMs: 10 * MINUTE, run: warnOperators },
      { name: 'deleteUnusedHouseholds', everyMs: DAY, run: deleteUnusedHouseholds },
      { name: 'cleanUpInactive', everyMs: DAY, run: cleanUpInactive },
      { name: 'removeOrphanedFiles', everyMs: DAY, run: removeOrphanedFiles },
      { name: 'recountStorage', everyMs: DAY, run: recountStorage },
      { name: 'purgeRemovedItems', everyMs: DAY, run: purgeRemovedItems },
    ],
  },
  // On its own: somebody waits for the mail with the link, and a slow mail server must not delay the rest.
  { lock: LOCKS.mailJobs, tickMs: 5 * SECOND, jobs: [{ name: 'sendPendingMails', everyMs: 0, run: sendPendingMails }] },
]

/** Starts the runners at once. The returned function stops them and waits for the running ticks. */
export function startJobs(deps: MailDeps, runners = RUNNERS): () => Promise<void> {
  const stopping = new AbortController()
  const { signal } = stopping
  const running = Promise.all(runners.map((runner) => loop(deps, runner, signal)))
  return async () => {
    stopping.abort()
    await running
  }
}

async function loop(deps: MailDeps, runner: Runner, signal: AbortSignal): Promise<void> {
  const lastRuns = new Map<Job, number>()
  // The next tick is scheduled only after the previous one, so they never overlap.
  while (!signal.aborted) {
    await tick(deps, runner, lastRuns, signal).catch((error: unknown) => logFailure('Job runner', error))
    await sleep(runner.tickMs, undefined, { signal }).catch(() => {})
  }
}

/** Does nothing while another server is at it. */
async function tick(deps: MailDeps, { lock, jobs }: Runner, lastRuns: Map<Job, number>, signal: AbortSignal): Promise<void> {
  // The lock belongs to the connection, not to a transaction, which would stay open during the
  // delivery of mails. Should the connection break, another server may start early; the jobs
  // themselves are safe to run in parallel.
  const client = await deps.db.$client.connect()
  // Without a listener, a connection lost in the meantime would crash the process.
  client.on('error', (error) => logFailure('Job lock', error))
  try {
    const { rows } = await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [lock])
    if (!rows[0]?.locked) return
    for (const job of jobs) {
      if (signal.aborted) return
      const startedAt = deps.now().getTime()
      if (startedAt - (lastRuns.get(job) ?? -Infinity) < job.everyMs) continue
      try {
        await job.run(deps, signal)
        lastRuns.set(job, startedAt)
      } catch (error) {
        logFailure(`Job ${job.name}`, error)
      }
    }
  } finally {
    // Closing the connection releases the lock, also when the connection is already broken.
    client.release(true)
  }
}

const logFailure = (what: string, error: unknown) => console.error(`${what} failed:`, loggable(error))
