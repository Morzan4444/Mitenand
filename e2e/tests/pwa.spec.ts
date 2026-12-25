import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { startServer } from '../support/stack.ts'
import { createHousehold, expect, signUp, test } from '../support/test.ts'

const shellIsCached = (page: Page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
const cachedPaths = (page: Page) =>
  page.evaluate(async () => {
    const requests = await Promise.all((await caches.keys()).map(async (key) => (await caches.open(key)).keys()))
    return requests.flat().map(({ url }) => new URL(url).pathname)
  })

test('Titel und installierte App heissen Mitenand', async ({ page }) => {
  await page.goto('/login')
  await expect(page).toHaveTitle(/Mitenand/)
  const manifest = await page.request.get('/manifest.webmanifest')
  expect(await manifest.json()).toMatchObject({ name: 'Mitenand', short_name: 'Mitenand' })
})

test('fremder Code im HTML läuft nicht, und der Test merkt es', async ({ page, violations }) => {
  await page.goto('/login')
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<img src="/nichts" onerror="window.hacked = true">')
    const script = document.createElement('script')
    script.textContent = 'window.hacked = true'
    document.body.append(script)
  })
  await expect.poll(() => violations.length).toBeGreaterThanOrEqual(2)
  expect(await page.evaluate(() => 'hacked' in window)).toBe(false)
  violations.length = 0
})

test('speichert nur die App-Hülle und startet damit auch ohne Verbindung', async ({ page, context }) => {
  await signUp(context, 'Anna')
  await createHousehold(context, 'WG Sonnenweg')
  await page.goto('/')
  await shellIsCached(page)
  await page.reload()
  await expect(page.getByRole('region', { name: 'Wer hier wohnt' })).toContainText('Anna')
  const paths = await cachedPaths(page)
  expect(paths).toEqual(expect.arrayContaining(['/', '/manifest.webmanifest', '/icon.svg']))
  expect(paths.filter((path) => !/^\/(assets\/[^/]+|[\w-]+\.(svg|png|webmanifest))?$/.test(path))).toEqual([])

  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  await context.setOffline(false)
  await page.getByRole('button', { name: 'Nochmals versuchen' }).click()
  await expect(page.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
})

for (const firstVisit of [true, false]) {
  test(`eine neue Version kommt an, auch in einer offenen App (${firstVisit ? 'erster' : 'späterer'} Besuch)`, async ({ page }) => {
    // An own server, because the files are changed while it runs.
    const dir = await mkdtemp(join(tmpdir(), 'wg-version-'))
    const webDir = join(dir, 'web')
    await cp(process.env.E2E_WEB_DIR!, webDir, { recursive: true })
    const server = await startServer({
      databaseUrl: process.env.E2E_DATABASE_URL!,
      webDir,
      logFile: join(dir, 'server.log'),
      port: 3100 + test.info().parallelIndex,
    })
    try {
      await page.goto(`${server.url}/login`)
      await shellIsCached(page)
      if (!firstVisit) await page.reload()
      await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)

      const replace = async (file: string, from: RegExp, to: string) => {
        const path = join(webDir, file)
        const before = await readFile(path, 'utf8')
        expect(before).toMatch(from)
        await writeFile(path, before.replace(from, to))
      }
      await replace('index.html', /<html /, '<html data-version="neu" ')
      await replace('sw.js', /shell-/, 'shell-neu-')

      // What happens when somebody returns to the app.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await expect.poll(() => page.evaluate(() => caches.keys())).toEqual([expect.stringMatching(/^shell-neu-/)])
      await page.getByRole('link', { name: 'Konto erstellen' }).click()
      await expect(page.locator('html[data-version=neu]')).toBeAttached()
      await expect(page.getByRole('heading', { name: 'Konto erstellen' })).toBeVisible()
    } finally {
      await server.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })
}
