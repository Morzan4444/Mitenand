import { hostname } from 'node:os'
import { join } from 'node:path'

export const RESULTS_DIR = join(import.meta.dirname, '../results')

// Set by the main process and inherited by the test processes. The host name is the container id.
process.env.E2E_RUN ??= `${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}-${hostname()}`

/** Pictures and traces of this run; runs at the same time do not share it. */
export const RUN_DIR = join(RESULTS_DIR, process.env.E2E_RUN)
