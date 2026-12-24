import { isNotNull, sql } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import { households, operatorWarnings, receipts, storageUsage, users } from '../db/schema.js'
import { countMailsToday, countWaitingMails, enqueueMail } from '../mail/outbox.js'
import { operatorMail, type LimitName } from './mails.js'

const MB = 1024 * 1024
const GB = 1024 * MB
const WARN_AT = 0.8

type Deps = Pick<AppDeps, 'config' | 'db' | 'now'>

/** How much of the server is in use. Contains no more than numbers. A limit that is off is null. */
export async function loadUsage({ config, db, now }: Deps) {
  const limitPerHouseholdBytes = config.LIMIT_RECEIPT_MB_PER_HOUSEHOLD * MB || null
  const perHousehold = db
    .select({ bytes: sql<string>`sum(${receipts.bytes})`.as('bytes') })
    .from(receipts)
    .groupBy(receipts.householdId)
    .as('per_household')
  const near =
    limitPerHouseholdBytes === null
      ? sql`false`
      : sql`${perHousehold.bytes} >= ${limitPerHouseholdBytes * WARN_AT}`
  const [photos] = await db
    .select({
      usedBytes: sql`coalesce(sum(${perHousehold.bytes}), 0)`.mapWith(Number),
      largestHouseholdBytes: sql`coalesce(max(${perHousehold.bytes}), 0)`.mapWith(Number),
      householdsNearLimit: sql`count(*) filter (where ${near})`.mapWith(Number),
    })
    .from(perHousehold)
  const [total] = await db.select({ bytes: storageUsage.receiptBytes }).from(storageUsage)
  return {
    accounts: await db.$count(users, isNotNull(users.emailVerifiedAt)),
    households: against(config.LIMIT_HOUSEHOLDS_TOTAL, await db.$count(households)),
    receipts: { ...photos!, limitPerHouseholdBytes, warning: photos!.householdsNearLimit > 0 },
    storage: against(config.LIMIT_RECEIPT_GB_TOTAL * GB, total!.bytes),
    emailsToday: {
      ...against(config.LIMIT_EMAILS_PER_DAY, (await countMailsToday(db, now())).total),
      waiting: await countWaitingMails(db),
    },
  }
}

const against = (limit: number, used: number) => ({
  used,
  limit: limit || null,
  warning: limit > 0 && used >= limit * WARN_AT,
})

/** Tells the operators about every limit that is nearly reached, once a day (UTC). */
export async function warnOperators(deps: Deps): Promise<void> {
  const { config, db, now } = deps
  if (config.OPERATOR_EMAILS.length === 0) return
  const usage = await loadUsage(deps)
  const warnings: Record<LimitName, boolean> = {
    households: usage.households.warning,
    receipts: usage.receipts.warning,
    storage: usage.storage.warning,
    emails: usage.emailsToday.warning,
  }
  const day = now().toISOString().slice(0, 10)
  for (const limitName of Object.keys(warnings) as LimitName[]) {
    if (!warnings[limitName]) continue
    await db.transaction(async (tx) => {
      const { rowCount } = await tx.insert(operatorWarnings).values({ limitName, day }).onConflictDoNothing()
      if (!rowCount) return
      for (const to of config.OPERATOR_EMAILS) {
        await enqueueMail(tx, { to, ...operatorMail(config, limitName), priority: 'notice' })
      }
    })
  }
}
