import { and, count, eq, sql } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { receipts, storageUsage } from '../db/schema.js'
import { AppError, notFound } from '../errors.js'
import { currentHousehold, withHousehold, type Membership } from '../households/access.js'
import { assertUnlocked, lockForWriting, participants } from '../ledger/rules.js'
import { getEntry } from '../ledger/views.js'
import { convertImage } from './images.js'
import { removePhotos, removeUnreferenced, withTemporaryFile, writePhoto } from './store.js'
import { MB, GB } from '../units.js'

const MAX_PER_ENTRY = 10
/** Bounds the disk space that somebody can fill with unfinished uploads. */
const MAX_UPLOADS_PER_USER = 10

type Receipt = typeof receipts.$inferSelect
type Actor = { userId: string; householdId: string }
type Target = { id: string; entryId: string }

/**
 * Adds a photo to an expense. `receive` writes the upload to the given path. Repeating the call
 * with the same id returns the existing receipt, without looking at the upload again.
 */
export async function addReceipt(
  deps: AppDeps,
  actor: Actor,
  target: Target,
  receive: (path: string) => Promise<void>,
  /** Wraps the slow part, which does not need the database. */
  aside: <T>(fn: () => Promise<T>) => Promise<T>,
): Promise<{ receipt: Receipt; created: boolean }> {
  // Everything that can be refused is refused before the upload is read.
  const { existing, householdId } = await withHousehold(deps, actor, async (tx, me) => {
    const repeated = await findRepeated(tx, me, target)
    if (!repeated) {
      await assertRoom(tx, deps, target.entryId, 1)
      await assertServerHasRoom(tx, deps, 1)
    }
    return { existing: repeated, householdId: me.householdId }
  })
  if (existing) return { receipt: existing, created: false }

  const photo = await limitUploads(actor.userId, () =>
    aside(() =>
      withTemporaryFile(deps, householdId, async (path) => {
        await receive(path)
        return convertImage(path, actor.userId)
      }),
    ),
  )
  const file = await writePhoto(deps, householdId, photo)
  try {
    const result = await withHousehold(deps, { ...actor, lock: true }, async (tx, me) => {
      const now = deps.now()
      await lockForWriting(tx, me.id, now)
      const repeated = await findRepeated(tx, me, target)
      if (repeated) return { receipt: repeated, created: false }
      await assertRoom(tx, deps, target.entryId, photo.length)
      const receipt = { ...target, ...file, bytes: photo.length, createdBy: me.id, createdAt: now }
      await tx.insert(receipts).values(receipt)
      // Only now: with the insert, this transaction holds the total, so no other upload can overtake it.
      await assertServerHasRoom(tx, deps, 0)
      return { receipt, created: true }
    })
    if (!result.created) await removePhotos(deps, [file])
    return result
  } catch (error) {
    // If this fails too, the original error matters more, and the file is removed as an orphan later.
    await removeUnreferenced(deps, [file]).catch(() => {})
    throw error
  }
}

export async function getReceipt(tx: Tx, id: string): Promise<Receipt> {
  const receipt = await findReceipt(tx, id)
  if (!receipt) throw notFound()
  return receipt
}

export async function deleteReceipt(deps: AppDeps, actor: Actor, id: string): Promise<void> {
  const receipt = await withHousehold(deps, { ...actor, lock: true }, async (tx, me) => {
    await lockForWriting(tx, me.id, deps.now())
    const found = await getReceipt(tx, id)
    if (me.role !== 'admin' && found.createdBy !== me.id) {
      throw new AppError(403, 'NOT_ALLOWED', 'Das dürfen nur Admins und wer das Foto hochgeladen hat.')
    }
    await assertUnlocked(tx, participants(await getEntry(tx, found.entryId)))
    await tx.delete(receipts).where(isReceipt(id))
    return found
  })
  await removePhotos(deps, [receipt])
}

const isReceipt = (id: string) => and(eq(receipts.householdId, currentHousehold), eq(receipts.id, id))

async function findReceipt(tx: Tx, id: string): Promise<Receipt | undefined> {
  const [receipt] = await tx.select().from(receipts).where(isReceipt(id))
  return receipt
}

async function findRepeated(tx: Tx, me: Membership, { id, entryId }: Target): Promise<Receipt | undefined> {
  const existing = await findReceipt(tx, id)
  if (existing && (existing.entryId !== entryId || existing.createdBy !== me.id)) {
    throw new AppError(409, 'ID_IN_USE', 'Unter dieser ID gibt es bereits ein anderes Foto.')
  }
  return existing
}

/** The entry takes another photo of this size. Only final with the lock on the household. */
async function assertRoom(tx: Tx, { config }: AppDeps, entryId: string, bytes: number): Promise<void> {
  const entry = await getEntry(tx, entryId)
  if (entry.deletedAt) throw notFound()
  if (entry.kind !== 'expense') {
    throw new AppError(409, 'NOT_AN_EXPENSE', 'Fotos sind nur bei Ausgaben möglich.')
  }
  await assertUnlocked(tx, participants(entry))

  const [used] = await tx
    .select({
      ofEntry: count(sql`case when ${receipts.entryId} = ${entryId} then 1 end`),
      bytes: sql<string>`coalesce(sum(${receipts.bytes}), 0)`.mapWith(Number),
    })
    .from(receipts)
    .where(eq(receipts.householdId, currentHousehold))
  if (used!.ofEntry >= MAX_PER_ENTRY) {
    throw new AppError(409, 'TOO_MANY_RECEIPTS', `Eine Ausgabe kann höchstens ${MAX_PER_ENTRY} Fotos haben.`)
  }
  const limit = config.LIMIT_RECEIPT_MB_PER_HOUSEHOLD
  if (limit > 0 && used!.bytes + bytes > limit * MB) {
    throw new AppError(409, 'LIMIT_REACHED', 'Der Speicherplatz für Belegfotos dieser WG ist aufgebraucht.')
  }
}

/** The photos of all households together, those of this transaction included, leave room for so many bytes. */
async function assertServerHasRoom(tx: Tx, { config }: AppDeps, bytes: number): Promise<void> {
  const limit = config.LIMIT_RECEIPT_GB_TOTAL
  if (limit === 0) return
  const [total] = await tx.select({ bytes: storageUsage.receiptBytes }).from(storageUsage)
  if (total!.bytes + bytes > limit * GB) {
    throw new AppError(409, 'SERVER_STORAGE_FULL', 'Auf diesem Server ist kein Platz mehr für Belegfotos.')
  }
}

const uploads = new Map<string, number>()

async function limitUploads<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const current = uploads.get(userId) ?? 0
  if (current >= MAX_UPLOADS_PER_USER) {
    throw new AppError(429, 'TOO_MANY_REQUESTS', 'Zu viele Fotos auf einmal. Bitte später erneut versuchen.')
  }
  uploads.set(userId, current + 1)
  try {
    return await fn()
  } finally {
    const left = uploads.get(userId)! - 1
    if (left > 0) uploads.set(userId, left)
    else uploads.delete(userId)
  }
}
