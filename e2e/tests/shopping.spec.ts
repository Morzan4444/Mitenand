import { randomUUID } from 'node:crypto'
import type { Page, Route } from '@playwright/test'
import { flat } from '../support/money.ts'
import { api, createHousehold, db, expect, signUp, test } from '../support/test.ts'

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
const refuse = (route: Route, status = 409, code = 'LIST_FULL') =>
  route.fulfill({ status, json: { error: { code, message: 'x' } } })
const waiting = (page: Page) => page.getByRole('status').filter({ hasText: 'Verbindung' })
const deviceKeys = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('lists:')))
/** Installs the app on this device, so that it also opens without a connection. */
async function install(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)
  await expect(nameField(page)).toBeVisible()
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
  await expect(page.getByRole('heading', { name: 'Offen' })).toBeFocused()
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

test('scheitert nur das Entfernen, ist die Ausgabe trotzdem gespeichert, und das Entfernen wird nachgeholt', async ({ page }) => {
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
  await expect(waiting(page)).toHaveText('1 Änderung wartet auf Verbindung')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  expect(await stored(page, hid)).toEqual(['Milch'])
  await page.unroute('**/shopping/remove')
  await expect.poll(() => stored(page, hid), { timeout: 15_000 }).toEqual([])
  await expect(waiting(page)).toHaveCount(0)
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

test('ein Doppeltipp hakt nicht auch den nächsten Eintrag ab', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch', 'Brot', 'Eier', 'Tee', 'Reis'])
  await openList(page, hid)
  await expect(openItems(page)).toHaveCount(5)
  /** Where the name of the first item in the list is; whatever is there after a change gets the next tap. */
  const place = async (name: string) => {
    const { x, y } = (await page.getByRole('list', { name }).getByRole('listitem').first().locator('.name').boundingBox())!
    return { x: x + 5, y: y + 5 }
  }
  const { x, y } = await place('Offen')
  await page.mouse.click(x, y)
  await page.waitForTimeout(200)
  await page.mouse.click(x, y)
  await page.waitForTimeout(700)
  await expect(openItems(page)).toHaveCount(4)

  // The same directly on the box.
  const box = (await openItems(page).first().boundingBox())!
  await page.mouse.click(box.x + 5, box.y + 5)
  await page.waitForTimeout(200)
  await page.mouse.click(box.x + 5, box.y + 5)
  await page.waitForTimeout(700)
  await expect(openItems(page)).toHaveCount(3)

  // Another row is meant.
  await page.mouse.click(x, y)
  await page.waitForTimeout(100)
  await page.mouse.click(x, y + 50)
  await expect(openItems(page)).toHaveCount(1)
  await page.waitForTimeout(700)

  const inBasket = await place('Im Korb')
  await page.mouse.click(inBasket.x, inBasket.y)
  await page.waitForTimeout(200)
  await page.mouse.click(inBasket.x, inBasket.y)
  await page.waitForTimeout(700)
  await expect(basket(page)).toHaveCount(3)
})

test('was jemand während des Erfassens wieder auf offen stellt, bleibt auf der Liste', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch', 'Brot', 'Eier'], true)
  await openList(page, hid)
  const { items } = await api<{ items: { id: string; name: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
  const uncheck = (name: string) =>
    api(page.context(), 'PATCH', `/households/${hid}/shopping/${items.find((item) => item.name === name)!.id}`, { checked: false })
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await expect(page.getByLabel('Wofür?')).toHaveValue('Eier, Brot, Milch')
  await uncheck('Eier')
  await page.reload()
  await expect(page.getByLabel('Wofür?')).toHaveValue('Brot, Milch')
  // The list loaded after connecting must not be taken for the one after the change.
  await page.waitForTimeout(1000)
  const reloaded = page.waitForResponse((res) => res.request().method() === 'GET' && res.url().endsWith('/shopping'))
  await uncheck('Milch')
  await reloaded
  await expect(page.getByLabel('Wofür?')).toHaveValue('Brot, Milch')
  await page.getByLabel('Betrag').fill('3')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('link', { name: 'Brot, Milch' })).toBeVisible()
  await expect.poll(() => stored(page, hid)).toEqual(['Milch', 'Eier'])
})

test('was sich nicht hinzufügen liess, bleibt gemeldet, auch nach dem Neuladen, und lässt sich nochmals senden oder verwerfen', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  const isFull = (on: boolean) =>
    on
      ? page.route('**/shopping', (route) => (route.request().method() === 'POST' ? refuse(route) : route.continue()))
      : page.unroute('**/shopping')
  await isFull(true)
  for (const name of ['Milch', 'Brot']) {
    await nameField(page).fill(name)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toContainText(name)
  }
  await expect(page.getByRole('alert')).toContainText('Das ist nicht angekommen: Milch, Brot')
  await expect(page.getByText('Brot hinzugefügt')).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Das ist nicht angekommen: Milch, Brot')
  await isFull(false)
  await page.getByRole('button', { name: 'Nochmals versuchen' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => stored(page, hid)).toEqual(['Milch', 'Brot'])
  await isFull(true)
  await nameField(page).fill('Tee')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Tee')
  // An earlier one of the same name does not hide that this one was added.
  await isFull(false)
  await nameField(page).fill('Tee')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Tee hinzugefügt')).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Tee')
  await isFull(true)
  await nameField(page).fill('Reis')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Tee, Reis')
  await page.getByRole('button', { name: 'Verwerfen' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Einkaufsliste' })).toBeFocused()
  await expect(page.getByText('hinzugefügt')).toHaveCount(0)
})

test('Hinzufügen wird bestätigt, auch weit weg vom Ende der Liste, und ein Doppelklick stört nicht', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await nameField(page).fill('Milch')
  await page.getByRole('button', { name: 'Hinzufügen' }).dblclick()
  await expect(page.getByRole('status').filter({ hasText: 'Milch' })).toHaveText('Milch hinzugefügt')
  await expect(openItems(page)).toHaveCount(1)
  await expect(page.getByText('Bitte ausfüllen.')).toHaveCount(0)
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Hinzufügen' }).click()
  await expect(page.getByText('Bitte ausfüllen.')).toBeVisible()
})

test('wird das Abhaken weit unten abgelehnt, ist der Grund dort zu sehen', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, Array.from({ length: 40 }, (_, i) => `Vorrat ${i + 1}`))
  await openList(page, hid)
  await page.route('**/shopping/*', (route) => refuse(route, 400, 'VALIDATION_ERROR'))
  await box(page, 'Vorrat 38').click()
  await expect(page.getByRole('alert')).toContainText('Vorrat 38')
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
  await expect(nameField(page)).not.toBeInViewport()

  // Going back with the keyboard, the notice covers nothing that has the focus.
  await page.getByRole('button', { name: 'Vorrat 38 bearbeiten' }).focus()
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Shift+Tab')
    const isCovered = await page.evaluate(() => {
      const { left, top, width, height } = document.activeElement!.getBoundingClientRect()
      return document.elementFromPoint(left + width / 2, top + height / 2)?.closest('.messages') != null
    })
    expect(isCovered).toBe(false)
  }
})

test('entfernt jemand den Eintrag, der gerade bearbeitet wird, sagt es die Seite', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch', 'Brot'])
  await openList(page, hid)
  await page.getByRole('button', { name: 'Milch bearbeiten' }).click()
  await page.getByLabel('Name').fill('Hafermilch')
  const { items } = await api<{ items: { id: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
  await api(page.context(), 'POST', `/households/${hid}/shopping/remove`, { ids: [items[0]!.id] })
  const notice = page.getByText('«Milch» steht nicht mehr auf der Liste.')
  await expect(notice).toBeVisible()
  await expect(page.locator(':focus')).toContainText('«Milch»')
  await page.getByRole('button', { name: 'Schliessen' }).click()
  await expect(notice).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Einkaufsliste' })).toBeFocused()
})

test('verschwindet der Eintrag aus dem offenen Formular, bleibt der Fokus dort, wo jemand schon weiterschreibt', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch', 'Brot'])
  await openList(page, hid)
  await page.getByRole('button', { name: 'Milch bearbeiten' }).click()
  await nameField(page).fill('Te')
  const { items } = await api<{ items: { id: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
  await api(page.context(), 'POST', `/households/${hid}/shopping/remove`, { ids: [items[0]!.id] })
  await expect(page.getByRole('status').filter({ hasText: '«Milch» steht nicht mehr auf der Liste.' })).toBeVisible()
  await expect(nameField(page)).toBeFocused()
  await page.keyboard.type('e')
  await expect(nameField(page)).toHaveValue('Tee')
})

test('ohne Verbindung hinzufügen und abhaken; mit Verbindung sieht es Ben', async ({ page, context, newPerson }) => {
  const { hid, ben } = await flat(page, newPerson)
  await stock(page, hid, ['Milch', 'Brot'])
  await openList(ben.page, hid)
  await expect(openItems(ben.page)).toHaveCount(2)
  await openList(page, hid)
  await expect(openItems(page)).toHaveCount(2)

  await context.setOffline(true)
  await add(page, 'Tee')
  await box(page, 'Milch').click()
  await expect(waiting(page)).toHaveText('2 Änderungen warten auf Verbindung')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(openItems(page)).toHaveCount(2)
  // Meanwhile, Ben changes something else.
  await box(ben.page, 'Brot').click()
  await expect(basket(ben.page)).toHaveCount(1)

  // From here on, nothing may jump back.
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    new MutationObserver(() => {
      const names = [...document.querySelectorAll('.item:not(.done) .name')].map(({ textContent }) => textContent)
      if (names.includes('Milch') || !names.includes('Tee')) seen.push(names.join())
    }).observe(document.body, { childList: true, subtree: true, attributes: true })
  })
  await context.setOffline(false)
  await expect(openItems(ben.page)).toHaveCount(1)
  await expect(box(ben.page, 'Tee')).not.toBeChecked()
  await expect(box(ben.page, 'Milch')).toBeChecked()
  await expect(basket(page)).toHaveCount(2)
  await expect(waiting(page)).toHaveCount(0)
  await page.waitForTimeout(1000)
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([])
})

test('App ohne Verbindung neu geöffnet: Liste ist da, abhaken geht, kommt später an', async ({ page, context }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch', 'Brot'])
  await openList(page, hid)
  await install(page)
  await expect(openItems(page)).toHaveCount(2)
  await context.setOffline(true)

  // Like the icon of the installed app.
  await page.goto('/')
  await expect(page).toHaveURL(`/h/${hid}/lists/shopping`)
  await expect(openItems(page)).toHaveCount(2)
  await expect(waiting(page)).toHaveText('Ohne Verbindung: Du siehst den letzten bekannten Stand.')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await box(page, 'Milch').click()
  await expect(waiting(page)).toHaveText('1 Änderung wartet auf Verbindung')
  await page.reload()
  await expect(basket(page)).toHaveCount(1)
  await expect(openItems(page)).toHaveCount(1)

  // Everything else still needs a connection.
  for (const name of ['Geld', 'Start', 'WG']) {
    await page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name, exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  }
  await page.getByRole('link', { name: 'Dein Konto' }).click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  await page.goBack()
  await page.getByRole('link', { name: 'Listen' }).click()
  await nameField(page).fill('Te')

  await context.setOffline(false)
  await expect(waiting(page)).toHaveCount(0, { timeout: 15_000 })
  // Whoever is typing is not interrupted.
  await expect(nameField(page)).toHaveValue('Te')
  await expect.poll(() => db('select name from shopping_items where household_id = $1 and checked_at is not null', [hid])).toEqual([{ name: 'Milch' }])
  await expect(basket(page)).toHaveCount(1)
  await page.getByRole('link', { name: 'Geld' }).click()
  await expect(page.getByRole('heading', { name: 'Geld', exact: true })).toBeVisible()
})

test('geht die Antwort verloren, entsteht kein doppelter Eintrag', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  let lost = 0
  await page.route('**/shopping', async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.continue()
    lost++
    await route.fetch()
    await route.abort()
  })
  await add(page, 'Milch')
  await expect.poll(() => deviceKeys(page), { timeout: 15_000 }).not.toContainEqual(expect.stringContaining(':op:'))
  expect(lost).toBe(1)
  expect(await stored(page, hid)).toEqual(['Milch'])
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('nach dem Abmelden ist nichts mehr im Speicher des Geräts', async ({ page, context }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await add(page, 'Milch')
  const second = await context.newPage()
  await openList(second, hid)
  await expect(openItems(second)).toHaveCount(1)
  expect(await deviceKeys(page)).toHaveLength(3)
  await page.goto('/account')
  await page.getByRole('button', { name: 'Abmelden' }).click()
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
  await expect(second.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(await deviceKeys(page)).toEqual([])
})

test('abmelden mit wartenden Änderungen fragt zuerst', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await page.route('**/shopping', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()))
  await add(page, 'Milch')
  await add(page, 'Brot')
  await page.getByRole('link', { name: 'Dein Konto' }).click()
  const logout = page.getByRole('button', { name: 'Abmelden', exact: true })
  await logout.click()
  const question = page.getByRole('group', { name: '2 Änderungen an der Einkaufsliste sind noch nicht angekommen.' })
  await expect(question).toBeFocused()
  await question.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(logout).toBeFocused()
  expect(await deviceKeys(page)).toContainEqual(expect.stringContaining(':op:'))
  await logout.click()
  await page.getByRole('button', { name: 'Trotzdem abmelden' }).click()
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
  expect(await deviceKeys(page)).toEqual([])
  expect(await db('select from shopping_items where household_id = $1', [hid])).toEqual([])
})

test('was Anna nicht mehr senden konnte, sieht und sendet Ben auf demselben Gerät nicht', async ({ page, context, newPerson }) => {
  const { hid, ben } = await flat(page, newPerson)
  await openList(page, hid)
  await page.route('**/shopping', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()))
  await add(page, 'Geschenk für Ben')
  // The session of Anna ends without signing out, and Ben takes over the device.
  await context.clearCookies()
  await context.addCookies(await ben.context.cookies())
  // Only now, or the page could still send it for Anna.
  await page.unroute('**/shopping')
  await page.reload()
  await expect(page.getByText('Alles da')).toBeVisible()
  await page.waitForTimeout(1000)
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(waiting(page)).toHaveCount(0)
  expect(await db('select from shopping_items where household_id = $1', [hid])).toEqual([])
  expect((await deviceKeys(page)).filter((key) => key.includes(':op:'))).toEqual([])
})

test('zwei Fenster zeigen dieselben wartenden Änderungen', async ({ page, context }) => {
  const hid = await alone(page)
  await openList(page, hid)
  const second = await context.newPage()
  await openList(second, hid)
  await context.setOffline(true)
  await add(page, 'Milch')
  await expect(box(second, 'Milch')).toBeVisible()
  await box(second, 'Milch').click()
  await expect(basket(page)).toHaveCount(1)
  await context.setOffline(false)
  await expect(waiting(page)).toHaveCount(0, { timeout: 15_000 })
  await expect(waiting(second)).toHaveCount(0, { timeout: 15_000 })
  expect(await db('select name, checked_at is not null as checked from shopping_items where household_id = $1', [hid])).toEqual([
    { name: 'Milch', checked: true },
  ])
})

test('kommen die Änderungen an, während die Frage vor dem Abmelden offen ist, ist der Fokus wieder bei «Abmelden»', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await page.route('**/shopping', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()))
  await add(page, 'Milch')
  await page.getByRole('link', { name: 'Dein Konto' }).click()
  await page.getByRole('button', { name: 'Abmelden', exact: true }).click()
  await expect(page.getByRole('group', { name: '1 Änderung' })).toBeFocused()
  await page.unroute('**/shopping')
  await expect(page.getByRole('button', { name: 'Abmelden', exact: true })).toBeFocused({ timeout: 15_000 })
  expect(await stored(page, hid)).toEqual(['Milch'])
})

test('der Hinweis auf wartende Änderungen erscheint in einem Element, das schon da war', async ({ page, context }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch'])
  await openList(page, hid)
  const hint = page.locator('.offline[role=status]')
  await expect(hint).toHaveText('')
  await hint.evaluate((element) => element.setAttribute('data-seen', ''))
  await context.setOffline(true)
  await box(page, 'Milch').click()
  await expect(page.locator('.offline[data-seen]')).toHaveText('1 Änderung wartet auf Verbindung')
})

test('hakt jemand den Eintrag im offenen Formular ab, bleibt der Fokus, wo er ist', async ({ page }) => {
  const hid = await alone(page)
  await stock(page, hid, ['Milch', 'Brot'])
  await openList(page, hid)
  const { items } = await api<{ items: { id: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
  const setChecked = (checked: boolean) => api(page.context(), 'PATCH', `/households/${hid}/shopping/${items[0]!.id}`, { checked })
  const form = (name: string) => page.getByRole('list', { name }).getByLabel('Menge')
  await page.getByRole('button', { name: 'Milch bearbeiten' }).click()
  await expect(page.getByLabel('Name')).toBeFocused()
  await nameField(page).fill('Te')
  await setChecked(true)
  await expect(form('Im Korb')).toBeVisible()
  await expect(nameField(page)).toBeFocused()

  // Whoever is typing in the form stays in the same field.
  await form('Im Korb').fill('2')
  await setChecked(false)
  await expect(form('Offen')).toBeFocused()
  await expect(form('Offen')).toHaveValue('2')
})
