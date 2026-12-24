import { setTimeout as sleep } from 'node:timers/promises'
import { deleteExpired } from '../auth/service.js'
import { loggable } from '../errors.js'
import { sendPendingMails, type MailDeps } from '../mail/outbox.js'
import { bookDueExpenses } from '../recurring/service.js'

const MINUTE = 60_000
// Arbitrary, but different from the other advisory locks and the same across releases.
const JOBS_LOCK = 7_305_005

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

const JOBS: Job[] = [
  { name: 'bookDueExpenses', everyMs: 0, run: bookDueExpenses },
  { name: 'sendPendingMails', everyMs: 0, run: sendPendingMails },
  { name: 'deleteExpired', everyMs: 60 * MINUTE, run: deleteExpired },
]

/** Runs the jobs now and then every minute. The returned function stops them and waits for the running tick. */
export function startJobs(deps: MailDeps, jobs = JOBS, tickMs = MINUTE): () => Promise<void> {
  const stopping = new AbortController()
  const { signal } = stopping
  const lastRuns = new Map<Job, number>()

  // The next tick is scheduled only after the previous one, so they never overlap.
  const loop = async () => {
    while (!signal.aborted) {
      await tick(deps, jobs, lastRuns, signal).catch((error: unknown) => logFailure('Job runner', error))
      await sleep(tickMs, undefined, { signal }).catch(() => {})
    }
  }
  const running = loop()
  return () => {
    stopping.abort()
    return running
  }
}

/** Does nothing while another server is at it. */
async function tick(deps: MailDeps, jobs: Job[], lastRuns: Map<Job, number>, signal: AbortSignal): Promise<void> {
  // The lock belongs to the connection, not to a transaction, which would stay open during the
  // delivery of mails. Should the connection break, another server may start early; the jobs
  // themselves are safe to run in parallel.
  const client = await deps.db.$client.connect()
  // Without a listener, a connection lost in the meantime would crash the process.
  client.on('error', (error) => logFailure('Job lock', error))
  try {
    const { rows } = await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [JOBS_LOCK])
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
