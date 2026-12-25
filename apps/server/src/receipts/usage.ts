import { sql } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import { receipts, storageUsage } from '../db/schema.js'

/**
 * Adds up all photos again, in case the total was changed by something other than its triggers, such as
 * a repair by hand. Runs once a day; may be repeated and run in parallel.
 */
export async function recountStorage({ db }: Pick<AppDeps, 'db'>): Promise<void> {
  await db.transaction(async (tx) => {
    // First the lock, then the sum: every change that is not visible by then waits and is added to the
    // new total. Nothing else is locked, so this cannot deadlock with an upload, which takes it last.
    const [total] = await tx.select({ bytes: storageUsage.receiptBytes }).from(storageUsage).for('update')
    const [found] = await tx.select({ bytes: sql`coalesce(sum(${receipts.bytes}), 0)`.mapWith(Number) }).from(receipts)
    if (total!.bytes === found!.bytes) return
    console.error(`The total of all photos was ${total!.bytes} bytes instead of ${found!.bytes}; corrected.`)
    await tx.update(storageUsage).set({ receiptBytes: found!.bytes })
  })
}
