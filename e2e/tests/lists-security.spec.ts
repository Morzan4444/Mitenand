import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { day, flat } from '../support/money.ts'
import { api, expect, test } from '../support/test.ts'

/** Would report itself, and also be reported by the Content-Security-Policy, if it were ever run. */
const HTML = '<img src=x onerror="window.hacked=1"><b>fett</b>'
const main = (page: Page) => page.getByRole('main')
const expectPlainText = async (page: Page, times = 1) => {
  await expect.poll(async () => (await main(page).innerText()).split(HTML).length - 1).toBeGreaterThanOrEqual(times)
  expect(await page.evaluate(() => [document.querySelectorAll('img[src=x], main b').length, 'hacked' in window])).toEqual([0, false])
}
const stored = (page: Page) =>
  page.evaluate(async () => {
    const requests = await Promise.all((await caches.keys()).map(async (key) => (await caches.open(key)).keys()))
    return {
      cached: requests.flat().map(({ url }) => new URL(url).pathname),
      databases: (await indexedDB.databases()).length,
      session: sessionStorage.length,
      local: Object.keys(localStorage),
      content: JSON.stringify({ ...localStorage }),
    }
  })

test('HTML in Einträgen und Aufgaben erscheint überall als Text', async ({ page, newPerson }) => {
  test.slow()
  const { hid, url, anna } = await flat(page, newPerson)
  await page.goto(url('/lists/shopping'))
  await page.getByLabel('Was fehlt?').fill(HTML)
  await page.getByLabel('Menge').fill('<b>2</b>')
  await page.getByRole('button', { name: 'Hinzufügen' }).click()
  // In the list and in the confirmation.
  await expectPlainText(page, 2)
  await expect(page.getByRole('checkbox', { name: `${HTML} <b>2</b>` })).toBeVisible()
  const checked = page.waitForResponse((res) => res.request().method() === 'PATCH' && res.ok())
  await page.getByRole('checkbox', { name: HTML }).click()
  await expect(page.getByRole('list', { name: 'Im Korb' })).toContainText(HTML)
  await checked
  await page.route('**/shopping/*', (route) => route.fulfill({ status: 400, json: { error: { code: 'UNREADABLE_TEXT', message: HTML } } }))
  await page.getByRole('checkbox', { name: HTML }).click()
  await expect(page.getByRole('alert')).toContainText(HTML)
  await expectPlainText(page, 2)
  await page.unroute('**/shopping/*')
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await expect(page.getByLabel('Wofür?')).toHaveValue(HTML)

  const task = { id: randomUUID(), title: HTML, note: `</script>\n${HTML}`, assigneeId: anna.id, dueOn: day() }
  await api(page.context(), 'POST', `/households/${hid}/tasks`, task)
  await page.goto(url('/lists/tasks'))
  await page.getByText('Notiz', { exact: true }).click()
  await expectPlainText(page, 2)
  await page.getByRole('link', { name: `${HTML} bearbeiten` }).click()
  await expect(page.getByLabel('Was ist zu tun?')).toHaveValue(HTML)
  await expect(page.getByLabel('Notiz')).toHaveValue(`</script>\n${HTML}`)
  await page.goto(url())
  await expectPlainText(page)
  await page.getByRole('checkbox', { name: HTML }).click()
  await expect(page.getByRole('status').filter({ hasText: 'ist erledigt' })).toContainText(HTML)
  await expectPlainText(page)
  await page.goto(url('/lists/tasks'))
  await page.getByText('Erledigt', { exact: true }).click()
  await expect(page.getByRole('list', { name: 'Erledigt' })).toContainText(HTML)
  await expectPlainText(page)
})

test('auf dem Gerät liegt nur die Einkaufsliste, und nach Auszug und Abmelden nichts mehr', async ({ page, newPerson }) => {
  const { hid, url, ben, moveOut, expense } = await flat(page, newPerson)
  await expense(ben, 4200, 'Geheime Ausgabe')
  await api(page.context(), 'POST', `/households/${hid}/shopping`, { id: randomUUID(), name: 'Milch' })
  await api(page.context(), 'POST', `/households/${hid}/tasks`, { id: randomUUID(), title: 'Geheime Aufgabe', dueOn: day() })
  const own = ben.page
  await own.goto(url())
  await own.evaluate(async () => void (await navigator.serviceWorker.ready))
  await own.reload()
  // All answers of the API now pass by the service worker.
  for (const [path, text] of [['', 'Geheime Aufgabe'], ['/money', 'Geheime Ausgabe'], ['/lists/tasks', 'Geheime Aufgabe'], ['/lists/shopping', 'Milch']]) {
    await own.goto(url(path))
    await expect(main(own)).toContainText(text!)
  }
  await expect.poll(async () => (await stored(own)).content).toContain('Milch')
  const before = await stored(own)
  expect(before.cached.filter((path) => path.startsWith('/api') || path.startsWith('/h/'))).toEqual([])
  expect(before).toMatchObject({ databases: 0, session: 0 })
  for (const secret of ['Geheim', '4200', '@example.com', 'Ben', 'Anna']) expect(before.content).not.toContain(secret)

  await moveOut(ben)
  await own.goto(url('/lists/shopping'))
  await expect(own).toHaveURL(new RegExp('/settlement$'))
  await expect.poll(async () => (await stored(own)).content).not.toContain('Milch')
  expect((await stored(own)).local.filter((key) => key.includes(hid))).toEqual([])

  await own.goto('/account')
  await own.getByRole('button', { name: 'Abmelden' }).click()
  await expect(own.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
  const after = await stored(own)
  expect(after).toMatchObject({ databases: 0, session: 0 })
  // Nothing but the id of the household that was opened last.
  expect(after.content).toBe(JSON.stringify({ household: hid }))
  expect(after.cached).toEqual(before.cached)
})
