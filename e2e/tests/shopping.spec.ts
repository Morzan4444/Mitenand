import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { flat } from '../support/money.ts'
import { api, createHousehold, expect, signUp, test } from '../support/test.ts'

const openItems = (page: Page) => page.getByRole('list', { name: 'Offen' }).getByRole('checkbox')
const basket = (page: Page) => page.getByRole('list', { name: 'Im Korb' }).getByRole('checkbox')
const box = (page: Page, name: string) => page.getByRole('checkbox', { name })
const nameField = (page: Page) => page.getByLabel('Was fehlt?')

async function openList(page: Page, hid: string) {
  await page.goto(`/h/${hid}/lists`)
  await expect(page.getByRole('heading', { name: 'Einkaufsliste' })).toBeVisible()
  await expect(page).toHaveURL(`/h/${hid}/lists/shopping`)
  await expect(nameField(page)).toBeVisible()
}
async function add(page: Page, name: string, quantity = '') {
  await nameField(page).fill(name)
  await page.getByLabel('Menge').fill(quantity)
  await page.getByRole('button', { name: 'Hinzufügen' }).click()
  await expect(box(page, name)).toBeVisible()
}
/** Puts items on the list without the user interface. */
async function stock(page: Page, hid: string, names: string[], checked = false) {
  for (const name of names) {
    const id = randomUUID()
    await api(page.context(), 'POST', `/households/${hid}/shopping`, { id, name })
    if (checked) await api(page.context(), 'PATCH', `/households/${hid}/shopping/${id}`, { checked: true })
  }
}
const stored = async (page: Page, hid: string) => {
  const { items } = await api<{ items: { name: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
  return items.map(({ name }) => name)
}
async function alone(page: Page) {
  await signUp(page.context(), 'Anna')
  return (await createHousehold(page.context(), 'WG Sonnenweg')).id
}

test('Ben sieht Annas Eintrag, ohne neu zu laden', async ({ page, newPerson }) => {
  const { hid, ben } = await flat(page, newPerson)
  await ben.page.goto(`/h/${hid}`)
  await expect(ben.page.getByRole('heading', { name: 'Wer hier wohnt' })).toBeAttached()
  await openList(page, hid)
  await add(page, 'Milch', '2 l')
  await ben.page.getByRole('link', { name: '1 Eintrag offen' }).click()
  await expect(box(ben.page, 'Milch 2 l')).toBeVisible()

  await add(page, 'Brot')
  await expect(openItems(ben.page)).toHaveCount(2)
  await box(ben.page, 'Milch').click()
  await expect(basket(page)).toHaveCount(1)
  await expect(openItems(page)).toHaveCount(1)
})

test('abhaken, entfernen, umbenennen', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await expect(page.getByText('Alles da')).toBeVisible()
  for (const name of ['Milch', 'Brot', 'Eier']) await add(page, name)

  await box(page, 'Milch').click()
  await expect(basket(page)).toHaveCount(1)
  await box(page, 'Milch').click()
  await expect(openItems(page)).toHaveCount(3)

  await page.getByRole('button', { name: 'Brot bearbeiten' }).click()
  await page.getByLabel('Name').fill('Ruchbrot')
  await page.getByRole('list').getByLabel('Menge').fill('500 g')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(box(page, 'Ruchbrot 500 g')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ruchbrot bearbeiten' })).toBeFocused()

  await page.getByRole('button', { name: 'Eier bearbeiten' }).click()
  await page.getByRole('button', { name: 'Eier entfernen' }).click()
  await expect(box(page, 'Eier')).toHaveCount(0)

  await box(page, 'Milch').click()
  await page.getByRole('button', { name: 'Abgehakte entfernen' }).click()
  await page.getByRole('button', { name: 'Wirklich entfernen?' }).click()
  await expect(page.getByRole('heading', { name: 'Im Korb' })).toHaveCount(0)
  await expect.poll(() => stored(page, hid)).toEqual(['Ruchbrot'])
  await page.reload()
  await expect(page.getByRole('checkbox')).toHaveCount(1)
})

test('aus Abgehaktem wird eine Ausgabe, und erst danach verschwinden die Einträge', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Seife'])
  await stock(page, hid, ['Milch', 'Brot'], true)
  await openList(page, hid)
  const start = async () => {
    await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
    await expect(page.getByLabel('Wofür?')).toHaveValue('Brot, Milch')
    await expect(page.getByLabel('Betrag')).toHaveValue('')
    await expect(page.getByLabel('Danach von der Einkaufsliste nehmen')).toBeChecked()
  }
  await start()
  await page.getByRole('link', { name: 'Zurück' }).click()
  await expect(basket(page)).toHaveCount(2)
  expect(await stored(page, hid)).toHaveLength(3)

  await start()
  await page.getByLabel('Betrag').fill('12.50')
  await page.route('**/expenses', (route) => route.abort())
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  expect(await stored(page, hid)).toHaveLength(3)
  await page.unroute('**/expenses')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('heading', { name: 'Geld', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Brot, Milch' })).toBeVisible()
  await expect.poll(() => stored(page, hid)).toEqual(['Seife'])
})

test('ohne Häkchen bleiben die Einträge nach der Ausgabe stehen', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch'], true)
  await openList(page, hid)
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await page.getByLabel('Betrag').fill('3')
  await page.getByLabel('Danach von der Einkaufsliste nehmen').uncheck()
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('link', { name: 'Milch' })).toBeVisible()
  expect(await stored(page, hid)).toEqual(['Milch'])
})

test('scheitert nur das Entfernen, ist die Ausgabe trotzdem gespeichert, und die Liste sagt, was noch da ist', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch'], true)
  await openList(page, hid)
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await page.getByLabel('Betrag').fill('3')
  await page.route('**/shopping/remove', (route) => route.abort())
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Gespeichert')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Milch' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('link', { name: 'Listen' }).click()
  await expect(page.getByRole('alert')).toContainText('Das ist nicht angekommen: Milch')
  await expect(basket(page)).toHaveCount(1)
})

test('was nicht mehr auf der Liste steht, kommt nicht in die Ausgabe', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch'], true)
  await openList(page, hid)
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await expect(page.getByLabel('Wofür?')).toHaveValue('Milch')
  const { items } = await api<{ items: { id: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
  await api(page.context(), 'POST', `/households/${hid}/shopping/remove`, { ids: items.map(({ id }) => id) })
  await page.reload()
  await expect(page.getByLabel('Wofür?')).toHaveValue('')
  await expect(page.getByLabel('Danach von der Einkaufsliste nehmen')).toHaveCount(0)
})

test('nur mit der Tastatur: drei Einträge nacheinander erfassen', async ({ page }) => {
  const hid = await alone(page)
  // Slower than anybody types: nobody has to wait for the answer.
  await page.route('**/shopping', async (route) => {
    if (route.request().method() === 'POST') await new Promise((resolve) => setTimeout(resolve, 1000))
    await route.continue()
  })
  await openList(page, hid)
  await nameField(page).focus()
  await page.keyboard.type('Milch')
  await page.keyboard.press('Tab')
  await page.keyboard.type('2 l')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Brot')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Eier')
  await page.keyboard.press('Enter')
  await expect(nameField(page)).toBeFocused()
  await expect(nameField(page)).toHaveValue('')
  await expect(page.getByLabel('Menge')).toHaveValue('')
  await expect(openItems(page)).toHaveCount(3)
  await expect.poll(() => stored(page, hid)).toEqual(['Milch', 'Brot', 'Eier'])

  // Checking moves on to the next one instead of losing the place.
  await box(page, 'Milch').focus()
  await page.keyboard.press('Space')
  await expect(box(page, 'Brot')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(box(page, 'Eier')).toBeFocused()
  await expect(basket(page)).toHaveCount(2)
})

test('ist die Liste voll, sagt sie es, und der Eintrag verschwindet wieder', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await page.route('**/shopping', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 409, json: { error: { code: 'LIST_FULL', message: 'x' } } }) : route.continue(),
  )
  await nameField(page).fill('Milch')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Die Liste ist voll. Entferne zuerst abgehakte Einträge.')
  await expect(page.getByRole('alert')).toContainText('Milch')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
})

test('eine eigene Änderung löst keine Flut von Anfragen aus', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await add(page, 'Milch')
  await page.waitForTimeout(1500)
  const seen: string[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/')) seen.push(`${request.method()} ${pathname.split('/').slice(5).join('/')}`)
  })
  await box(page, 'Milch').click()
  await expect(basket(page)).toHaveCount(1)
  await page.waitForTimeout(1500)
  expect(seen).toHaveLength(2)
  expect(seen[1]).toBe('GET shopping')
})

test('wer auszieht, sieht keine Liste und hat keine Verbindung', async ({ page, newPerson }) => {
  const { hid, ben, moveOut } = await flat(page, newPerson)
  await moveOut(ben)
  const events: string[] = []
  ben.page.on('request', (request) => {
    if (request.url().endsWith('/events')) events.push(request.url())
  })
  await ben.page.goto(`/h/${hid}/lists/shopping`)
  await expect(ben.page).toHaveURL(new RegExp(`/members/${ben.id}/settlement$`))
  await expect(ben.page.getByRole('link', { name: 'Listen' })).toHaveCount(0)
  expect(events).toEqual([])
})
