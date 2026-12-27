import { randomUUID } from 'node:crypto'
import type { ReadStream } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, inArray } from 'drizzle-orm'
import type { AppDeps } from '../app.js'
import type { Tx } from '../db/client.js'
import { receipts } from '../db/schema.js'
import { currentHousehold } from '../households/access.js'

type Files = Pick<AppDeps, 'config'>
/** Both ids come from the database or from here, never from a request. */
export type StoredFile = Pick<typeof receipts.$inferSelect, 'householdId' | 'fileId'>

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const HOUSEHOLD_DIR = new RegExp(`^${UUID}$`)
const OWN_FILE = new RegExp(`^(${UUID})\\.(webp|tmp)$`)
const ORPHANED_AFTER = 60 * 60_000

const pathOf = ({ config }: Files, { householdId, fileId }: StoredFile, extension: 'webp' | 'tmp') =>
  join(config.UPLOAD_DIR, householdId, `${fileId}.${extension}`)

/** Runs `fn` with the path for a temporary file, which is gone afterwards. */
export async function withTemporaryFile<T>(deps: Files, householdId: string, fn: (path: string) => Promise<T>) {
  await mkdir(join(deps.config.UPLOAD_DIR, householdId), { recursive: true })
  const path = pathOf(deps, { householdId, fileId: randomUUID() }, 'tmp')
  try {
    return await fn(path)
  } finally {
    await rm(path, { force: true })
  }
}

/** Under its final name, a file is always complete. */
export async function writePhoto(deps: Files, householdId: string, photo: Buffer): Promise<StoredFile> {
  const file = { householdId, fileId: randomUUID() }
  await withTemporaryFile(deps, householdId, async (path) => {
    await writeFile(path, photo, { flag: 'wx', mode: 0o600, flush: true })
    await rename(path, pathOf(deps, file, 'webp'))
  })
  return file
}

/** Undefined if the file is missing. The stream closes the file. */
export async function readPhoto(deps: Files, file: StoredFile) {
  try {
    const handle = await open(pathOf(deps, file, 'webp'))
    return handle.createReadStream()
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/**
 * For an answer that may be too large for the memory: `fill` writes it to the disk, from where it is
 * read as fast as the client takes it. The file has no name any more, so that it disappears by itself.
 */
export async function viaDisk(
  { config }: Files,
  fill: (write: (text: string) => Promise<unknown>) => Promise<void>,
): Promise<{ stream: ReadStream; bytes: number }> {
  await mkdir(config.UPLOAD_DIR, { recursive: true })
  const path = join(config.UPLOAD_DIR, `${randomUUID()}.tmp`)
  const handle = await open(path, 'wx+', 0o600)
  try {
    await rm(path)
    await fill((text) => handle.appendFile(text))
    return { stream: handle.createReadStream({ start: 0 }), bytes: (await handle.stat()).size }
  } catch (error) {
    await handle.close()
    throw error
  }
}

/** Call it after the commit. What cannot be deleted now is left to `removeOrphanedFiles`. */
export async function removePhotos(deps: Files, files: StoredFile[]): Promise<void> {
  await Promise.allSettled(files.map((file) => rm(pathOf(deps, file, 'webp'), { force: true })))
}

/**
 * Removes the photos that no row refers to. After a failed commit this is safer than deleting
 * blindly: if only the answer of the database got lost, the row exists and needs its file.
 */
export async function removeUnreferenced(deps: Files & Pick<AppDeps, 'db'>, files: StoredFile[]): Promise<void> {
  if (files.length === 0) return
  const ids = files.map((file) => file.fileId)
  const rows = await deps.db.select({ fileId: receipts.fileId }).from(receipts).where(inArray(receipts.fileId, ids))
  const used = new Set(rows.map((row) => row.fileId))
  await removePhotos(deps, files.filter((file) => !used.has(file.fileId)))
}

/** Deletes the rows of an entry inside of withHousehold; pass the result to `removePhotos` after the commit. */
export function deleteReceiptsOf(tx: Tx, entryId: string): Promise<StoredFile[]> {
  return tx
    .delete(receipts)
    .where(and(eq(receipts.householdId, currentHousehold), eq(receipts.entryId, entryId)))
    .returning({ householdId: receipts.householdId, fileId: receipts.fileId })
}

/**
 * Removes what a crash or a deleted household left behind: files named by this module that are
 * older than an hour and belong to no row. Returns how many it removed. What fails is logged and
 * tried again next time.
 */
export async function removeOrphanedFiles(deps: Pick<AppDeps, 'config' | 'db' | 'now'>): Promise<number> {
  const root = deps.config.UPLOAD_DIR
  let removed = 0
  for (const dir of await list(root)) {
    // Links are neither directories nor files here, so nothing outside is ever touched.
    if (!dir.isDirectory() || !HOUSEHOLD_DIR.test(dir.name)) continue
    const old: { name: string; fileId: string; isPhoto: boolean }[] = []
    for (const file of (await attempt(() => list(join(root, dir.name)))) ?? []) {
      const [name, fileId, extension] = OWN_FILE.exec(file.name) ?? []
      if (!name || !fileId || !file.isFile()) continue
      const age = await attempt(() => ageOf(join(root, dir.name, name), deps.now()))
      if (age !== undefined && age > ORPHANED_AFTER) old.push({ name, fileId, isPhoto: extension === 'webp' })
    }
    // Asked after listing: a file this old gets no row any more.
    const rows = await deps.db
      .select({ fileId: receipts.fileId })
      .from(receipts)
      .where(eq(receipts.householdId, dir.name))
    const used = new Set(rows.map((row) => row.fileId))
    for (const { name } of old.filter((file) => !file.isPhoto || !used.has(file.fileId))) {
      await attempt(async () => {
        await rm(join(root, dir.name, name), { force: true })
        removed++
      })
    }
  }
  return removed
}

/** One broken file or folder must not keep the others from being cleaned up. */
async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn()
  } catch (error) {
    console.error('Removing orphaned files failed:', error)
    return undefined
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

const list = (dir: string) =>
  readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if (isMissing(error)) return []
    throw error
  })

async function ageOf(path: string, now: Date): Promise<number | undefined> {
  try {
    return now.getTime() - (await stat(path)).mtimeMs
  } catch (error) {
    // Deleted in the meantime.
    if (isMissing(error)) return undefined
    throw error
  }
}
