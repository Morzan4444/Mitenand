import type { Page } from '@playwright/test'
import { api, createHousehold, expect, signUp, test } from '../support/test.ts'

// Playwright switches this cache off, and the small headless browser does not have it.
test.use({ channel: 'chromium', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } })

/** Notes what is on the screen in the moment in which a page comes back from the cache. */
const watchRestoring = (page: Page) =>
  page.addInitScript(() => {
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) sessionStorage.setItem('restored', document.body.innerText)
    })
    // Registered later than the listener of the app, so this runs after it and before anything is drawn.
    window.addEventListener('load', () => {
      window.addEventListener('pageshow', (event) => {
        if (event.persisted) sessionStorage.setItem('visible', String(document.body.checkVisibility()))
      })
    })
  })
// Not goBack(): it waits for a load event, which a page from this cache does not have.
const back = (page: Page) => page.evaluate(() => history.back())
// The app reloads the page, which can interrupt the question.
const restored = (page: Page) => page.evaluate(() => sessionStorage.getItem('restored')).catch(() => null)

test('nach dem Abmelden zeigt «Zurück» im Browser nichts mehr vom Konto', async ({ page, context }) => {
  const { email } = await signUp(context, 'Anna')
  await createHousehold(context, 'WG Sonnenweg')
  await watchRestoring(page)
  await page.goto('/')
  await page.getByRole('link', { name: 'Dein Konto' }).click()
  await expect(page.getByText(email)).toBeVisible()
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)
  const leaving = page.waitForEvent('domcontentloaded')
  await page.getByRole('button', { name: 'Abmelden' }).click()
  await leaving
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()

  await back(page)
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
  await expect(page.getByText(email)).toBeHidden()
  // Whether the browser used its cache here is up to it.
  expect((await restored(page)) ?? '').not.toContain(email)
})

test('eine Seite aus dem Cache des Browsers wird neu geladen', async ({ page, context }) => {
  const { email } = await signUp(context, 'Anna')
  await watchRestoring(page)
  await page.goto('/account')
  await expect(page.getByText(email)).toBeVisible()
  // A service worker that takes over throws pages out of this cache.
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)
  await page.evaluate(() => Object.assign(window, { oldPage: true }))
  await page.goto('/healthz')
  await api(context, 'POST', '/auth/logout')

  await back(page)
  await expect.poll(() => restored(page)).toContain(email)
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
  expect(await page.evaluate(() => 'oldPage' in window)).toBe(false)
  expect(await page.evaluate(() => sessionStorage.getItem('visible'))).toBe('false')
})
