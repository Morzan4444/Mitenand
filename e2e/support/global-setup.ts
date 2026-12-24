import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { RESULTS_DIR, RUN_DIR } from './run.ts'
import { buildWebApp, createDatabase, startServer } from './stack.ts'

/** Builds the web app outside the project, so that runs in parallel do not disturb each other. */
export default async function globalSetup() {
  await removeOldResults()
  const dir = await mkdtemp(join(tmpdir(), 'wg-e2e-'))
  const webDir = join(dir, 'web')
  const database = await createDatabase()
  const cleanUp = async () => {
    await database.drop()
    await rm(dir, { recursive: true, force: true })
  }
  try {
    await buildWebApp(webDir)
    const server = await startServer({ databaseUrl: database.url, webDir, logFile: join(dir, 'server.log') })
    // The tests run in other processes, which inherit these.
    process.env.E2E_DATABASE_URL = database.url
    process.env.E2E_WEB_DIR = webDir
    return async () => {
      console.log(`\nPictures and traces: ${relative(process.cwd(), RUN_DIR)}`)
      await server.stop()
      await cleanUp()
    }
  } catch (error) {
    await cleanUp()
    throw error
  }
}

/** Runs that are still going on are younger. */
async function removeOldResults() {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000
  for (const name of await readdir(RESULTS_DIR).catch(() => [])) {
    const dir = join(RESULTS_DIR, name)
    const info = await stat(dir).catch(() => undefined)
    if (info && info.mtimeMs < dayAgo) await rm(dir, { recursive: true, force: true })
  }
}
