import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { day, flat, photo, png } from '../support/money.ts'
import { api, db, expect, test } from '../support/test.ts'

const main = (page: Page) => page.getByRole('main')
const save = (page: Page) => page.getByRole('button', { name: 'Speichern', exact: true })
const balances = (page: Page) => page.getByRole('list', { name: 'Salden' })
const bookings = (page: Page) => page.getByRole('list', { name: 'Buchungen' })
const alert = (page: Page) => page.getByRole('alert')

async function fillExpense(page: Page, url: string, amount: string, description: string) {
  await page.goto(url)
  await page.getByRole('textbox', { name: 'Betrag' }).fill(amount)
  await page.getByLabel('Wofür?').fill(description)
}

test('Ausgabe mit Foto erfassen, Salden prüfen und einen Vorschlag als bezahlt markieren', async ({ page, newPerson }) => {
  const { url, balances: amounts } = await flat(page, newPerson)
  await page.goto(url())
  await page.getByRole('navigation').getByRole('link', { name: 'Geld' }).click()
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('90,00')
  await page.getByLabel('Wofür?').fill('Wocheneinkauf')
  await page.getByLabel('Aus Galerie wählen').setInputFiles([photo('beleg.png')])
  await expect(page.getByRole('img', { name: 'beleg.png' })).toBeVisible()
  await save(page).click()

  await expect(page.getByRole('heading', { name: 'Wocheneinkauf' })).toBeVisible()
  await page.getByRole('button', { name: 'Beleg 1 vergrössern' }).click()
  await expect(page.getByRole('dialog').getByRole('img')).toHaveJSProperty('naturalWidth', 60)
  await page.getByRole('dialog').getByRole('button', { name: 'Schliessen' }).click()
  await page.getByRole('link', { name: 'Zurück' }).click()

  await expect(main(page).getByText('Du bekommst')).toBeVisible()
  await expect(balances(page).getByRole('listitem').filter({ hasText: 'Anna' })).toContainText('bekommst CHF 60.00')
  await expect(balances(page).getByRole('listitem').filter({ hasText: 'Ben' })).toContainText('schuldet CHF 30.00')
  await expect(balances(page).getByRole('listitem').filter({ hasText: 'Caro' })).toContainText('schuldet CHF 30.00')
  const payments = page.getByRole('list', { name: 'So gleicht ihr aus' })
  await payments.getByRole('button', { name: 'Ben zahlt dir CHF 30.00: als bezahlt markieren' }).click()
  await expect(payments.getByRole('listitem')).toHaveCount(1)
  await expect(balances(page).getByRole('listitem').filter({ hasText: 'Ben' })).toContainText('ausgeglichen')
  expect(await amounts()).toEqual([3000, 0, -3000])
})

test('Aufteilung nach Anteilen und nach festen Beträgen', async ({ page, newPerson }) => {
  const { url, balances: amounts } = await flat(page, newPerson)
  await fillExpense(page, url('/money/new'), '90', 'Pizza')
  await page.getByRole('radio', { name: 'Nach Anteilen' }).check()
  const parts = page.getByRole('group', { name: 'Anteile' })
  await parts.getByLabel('Anna').fill('2')
  await expect(parts).toContainText('CHF 45.00')
  await parts.getByLabel('Caro').fill('0')
  await expect(parts).toContainText('CHF 60.00')
  await save(page).click()
  await expect(bookings(page)).toContainText('Pizza')
  expect(await amounts()).toEqual([3000, -3000, 0])

  await fillExpense(page, url('/money/new'), '50', 'Kino')
  await page.getByRole('radio', { name: 'Feste Beträge' }).check()
  await expect(page.getByText('Noch CHF 50.00 zu verteilen')).toBeVisible()
  await expect(save(page)).toBeDisabled()
  const amountsOf = page.getByRole('group', { name: 'Beträge' })
  await amountsOf.getByLabel('Ben').fill('30')
  await expect(page.getByText('Noch CHF 20.00 zu verteilen')).toBeVisible()
  await amountsOf.getByLabel('Caro').fill('25')
  await expect(page.getByText('CHF 5.00 zu viel verteilt')).toBeVisible()
  await expect(save(page)).toBeDisabled()
  await amountsOf.getByLabel('Caro').fill('20')
  await expect(page.getByText('Geht genau auf')).toBeVisible()
  await save(page).click()
  await expect(bookings(page)).toContainText('Kino')
  expect(await amounts()).toEqual([8000, -6000, -2000])
})

test('Doppelklick auf «Speichern» ergibt eine Ausgabe', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  await fillExpense(page, url('/money/new'), '12.50', 'Brot')
  await save(page).dblclick()
  await expect(bookings(page).getByRole('listitem')).toHaveCount(1)
  expect(await db('select id from entries where household_id = $1', [hid])).toHaveLength(1)
})

test('nach einem Netzfehler bleibt alles ausgefüllt und dieselbe ID wird nochmals gesendet', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  const ids: string[] = []
  await page.route('**/expenses', async (route) => {
    ids.push(route.request().postDataJSON().id)
    // The first request arrives, but its answer gets lost.
    if (ids.length === 1) {
      await route.fetch()
      return route.abort()
    }
    return route.continue()
  })
  await fillExpense(page, url('/money/new'), '12.50', 'Brot')
  await save(page).click()
  await expect(alert(page)).toContainText('Keine Verbindung')
  await expect(page.getByRole('textbox', { name: 'Betrag' })).toHaveValue('12.50')
  await expect(page.getByLabel('Wofür?')).toHaveValue('Brot')
  await save(page).click()
  await expect(bookings(page)).toContainText('Brot')
  expect(ids).toEqual([ids[0], ids[0]])
  expect(await db('select id from entries where household_id = $1', [hid])).toHaveLength(1)
  await fillExpense(page, url('/money/new'), '3', 'Milch')
  await save(page).click()
  await expect(bookings(page)).toContainText('Milch')
  expect(ids[2]).not.toBe(ids[0])
})

test('kam die erste Fassung doch an, führt der Hinweis zu ihr', async ({ page, newPerson }) => {
  const { url } = await flat(page, newPerson)
  await page.route('**/expenses', async (route) => {
    await route.fetch()
    return route.abort()
  }, { times: 1 })
  await fillExpense(page, url('/money/new'), '12.50', 'Brot')
  await save(page).click()
  await expect(alert(page)).toContainText('Keine Verbindung')
  await page.getByLabel('Wofür?').fill('Brot und Butter')
  await save(page).click()
  await expect(alert(page)).toContainText('schon gespeichert')
  await page.getByRole('link', { name: 'Gespeicherte Ausgabe bearbeiten' }).click()
  await expect(page.getByLabel('Wofür?')).toHaveValue('Brot')
})

test('ein anderes Datum ändert, wer dabei sein kann', async ({ page, newPerson }) => {
  const { hid, url, caro } = await flat(page, newPerson)
  await db('update memberships set joined_on = $2 where id = $1', [caro.id, day(-3)])
  await fillExpense(page, url('/money/new'), '10', 'Tee')
  const people = page.getByRole('group', { name: 'Für wen?' })
  await expect(people.getByRole('checkbox', { checked: true })).toHaveCount(3)
  await page.getByLabel('Datum').fill(day(-5))
  await expect(people.getByRole('checkbox')).toHaveCount(2)
  await expect(page.getByText('Caro wohnte an diesem Tag nicht hier und ist darum nicht dabei.')).toBeVisible()
  await page.getByLabel('Datum').fill(day(-3))
  await expect(people.getByRole('checkbox', { checked: true })).toHaveCount(3)
  await page.getByLabel('Datum').fill(day(-5))
  await save(page).click()
  await expect(bookings(page)).toContainText('Tee')
  expect(await db('select member_id from entry_shares where household_id = $1', [hid])).toHaveLength(2)
})

test('misslingt ein Foto, ist die Ausgabe trotzdem gespeichert', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  await fillExpense(page, url('/money/new'), '20', 'Putzmittel')
  const picker = page.getByLabel('Aus Galerie wählen')
  await picker.setInputFiles([
    { name: 'rechnung.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    { name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer: Buffer.from('ftypheic') },
  ])
  const photos = page.getByRole('list', { name: 'Fotos' })
  await expect(photos.getByRole('listitem').filter({ hasText: 'rechnung.pdf' })).toContainText('JPEG, PNG oder WebP')
  await expect(photos.getByRole('listitem').filter({ hasText: 'IMG_1.HEIC' })).toContainText('Maximale Kompatibilität')
  await page.getByRole('button', { name: 'rechnung.pdf entfernen' }).click()
  await page.getByRole('button', { name: 'IMG_1.HEIC entfernen' }).click()
  await expect(photos).toBeHidden()

  await picker.setInputFiles([photo('a.png'), photo('b.png')])
  let requests = 0
  await page.route('**/receipts?*', (route) => (++requests === 2 ? route.abort() : route.continue()))
  await save(page).click()
  await expect(page.getByRole('heading', { name: 'Die Ausgabe ist gespeichert' })).toBeVisible()
  await expect(photos.getByRole('listitem').filter({ hasText: 'b.png' })).toContainText('Keine Verbindung')
  await page.getByRole('button', { name: 'b.png nochmals hochladen' }).click()
  await expect(page.getByRole('button', { name: /^Beleg \d vergrössern$/ })).toHaveCount(2)
  expect(await db('select id from entries where household_id = $1', [hid])).toHaveLength(1)
})

test('grosse Fotos werden verkleinert, ein volles Kontingent wird erklärt', async ({ page, newPerson }) => {
  const { url, expense, anna } = await flat(page, newPerson)
  const { id } = await expense(anna, 1000, 'Lampe')
  await page.goto(url(`/money/entries/${id}`))
  let size = 0
  page.on('request', (request) => {
    if (request.url().includes('/receipts?')) size = Number(request.headers()['content-length'] ?? request.postDataBuffer()?.length ?? 0)
  })
  const large = png(2600, 1500, true)
  expect(large.length).toBeGreaterThan(10 * 1024 * 1024)
  await page.getByLabel('Aus Galerie wählen').setInputFiles([photo('gross.png', large)])
  await expect(page.getByRole('button', { name: 'Beleg 1 vergrössern' })).toBeVisible({ timeout: 20_000 })
  expect(size).toBeLessThan(10 * 1024 * 1024)

  await page.route('**/receipts?*', (route) =>
    route.fulfill({ status: 409, json: { error: { code: 'LIMIT_REACHED', message: 'x' } } }),
  )
  await page.getByLabel('Aus Galerie wählen').setInputFiles([photo('zuviel.png')])
  await expect(page.getByRole('list', { name: 'Fotos' })).toContainText('Speicherplatz für Fotos')

  await page.getByRole('button', { name: 'Beleg 1 vergrössern' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Foto löschen' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Wirklich löschen?' }).click()
  await expect(page.getByRole('button', { name: 'Beleg 1 vergrössern' })).toBeHidden()
})

test('auch eine wiederkehrende Ausgabe entsteht beim Wiederholen nur einmal', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  await page.goto(url('/money/recurring'))
  await page.getByRole('link', { name: 'Wiederkehrende Ausgabe anlegen' }).click()
  let lost = false
  await page.route('**/recurring', async (route) => {
    if (lost || route.request().method() !== 'POST') return route.fallback()
    lost = true
    await route.fetch()
    return route.abort()
  })
  await page.getByRole('textbox', { name: 'Betrag' }).fill('50')
  await page.getByLabel('Wofür?').fill('Internet')
  await page.getByLabel('Erste Buchung am').fill(day(3))
  await save(page).click()
  await expect(alert(page)).toContainText('Keine Verbindung')
  await page.getByLabel('Wofür?').fill('Internet und TV')
  await save(page).click()
  await expect(alert(page)).toContainText('schon gespeichert')
  await page.getByRole('link', { name: 'Gespeicherte Ausgabe bearbeiten' }).click()
  await expect(page.getByLabel('Wofür?')).toHaveValue('Internet', { timeout: 1000 })
  expect(await db('select id from recurring_expenses where household_id = $1', [hid])).toHaveLength(1)
})

test('Bearbeiten: Änderungen von anderen gehen nicht verloren, die eigenen Eingaben auch nicht', async ({ page, newPerson }) => {
  const { hid, url, anna, ben, expense } = await flat(page, newPerson)
  const { id, version } = await expense(anna, 9000, 'Einkauf')
  await page.goto(url(`/money/entries/${id}/edit`))
  await page.getByLabel('Wofür?').fill('Grosseinkauf')
  await api(ben.context, 'PUT', `/households/${hid}/entries/${id}`, {
    kind: 'expense',
    version,
    date: day(-10),
    description: 'Einkauf',
    amount: 8000,
    payerId: anna.id,
    split: { mode: 'equal', memberIds: [anna.id, ben.id] },
  })
  await save(page).click()
  await expect(alert(page)).toContainText('inzwischen geändert')
  await expect(page.getByLabel('Wofür?')).toHaveValue('Grosseinkauf')
  await page.getByRole('button', { name: 'Neuen Stand laden' }).click()
  await expect(main(page)).toContainText('Betrag: CHF 80.00 statt CHF 90.00')
  await expect(page.getByLabel('Wofür?')).toHaveValue('Grosseinkauf')
  await expect(page.getByRole('textbox', { name: 'Betrag' })).toHaveValue('80.00')
  await save(page).click()

  await expect(page.getByRole('heading', { name: 'Grosseinkauf' })).toBeVisible()
  const history = page.getByRole('list', { name: 'Verlauf' })
  await expect(history).toContainText('Ben hat')
  await expect(history).toContainText('Caro ist nicht mehr dabei, vorher CHF 30.00')
  await expect(history).toContainText('Beschreibung: «Grosseinkauf» statt «Einkauf»')
})

test('Löschen ist für alle sichtbar', async ({ page, newPerson }) => {
  const { url, ben, expense, balances: amounts } = await flat(page, newPerson)
  await expense(ben, 9000, 'Doppelt erfasst')
  await page.goto(url('/money'))
  await bookings(page).getByRole('link', { name: /Doppelt erfasst/ }).click()
  await page.getByRole('button', { name: 'Löschen' }).click()
  await page.getByRole('button', { name: 'Wirklich löschen?' }).click()
  await expect(page.getByRole('heading', { name: 'Geld' })).toBeVisible()
  await expect(bookings(page)).toBeHidden()
  await page.getByRole('link', { name: 'Gelöschte Buchungen' }).click()
  await expect(page.getByRole('list', { name: 'Gelöschte Buchungen' })).toContainText('Gelöscht von dir')
  await page.getByRole('link', { name: /Doppelt erfasst/ }).click()
  await expect(page.getByRole('list', { name: 'Verlauf' })).toContainText('Du hast')
  await expect(page.getByRole('button', { name: 'Löschen' })).toBeHidden()
  expect(await amounts()).toEqual([0, 0, 0])
})

test('Zahlung von Hand erfassen und korrigieren', async ({ page, newPerson }) => {
  const { url, caroOwes, balances: amounts } = await flat(page, newPerson)
  await caroOwes()
  await page.goto(url('/money'))
  await page.getByRole('link', { name: 'Zahlung erfassen' }).click()
  await page.getByRole('group', { name: 'Wer hat bezahlt?' }).getByLabel('Caro').check()
  await page.getByRole('group', { name: 'An wen?' }).getByLabel('Anna').check()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('10')
  await save(page).click()
  await expect(bookings(page)).toContainText('Caro an dich')
  expect(await amounts()).toEqual([500, 3000, -3500])
  await bookings(page).getByRole('link', { name: /Caro an dich/ }).click()
  await page.getByRole('link', { name: 'Bearbeiten' }).click()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('15')
  await save(page).click()
  await expect(page.getByRole('list', { name: 'Verlauf' })).toContainText('Betrag: CHF 15.00 statt CHF 10.00')
  expect(await amounts()).toEqual([0, 3000, -3000])
})

test('Caro zieht mit Schulden aus, bezahlt beide und die Abrechnung wird abgeschlossen', async ({ page, newPerson }) => {
  const { url, caro, caroOwes, balances: amounts } = await flat(page, newPerson)
  await caroOwes()
  await page.goto(url('/household'))
  await page.getByRole('link', { name: 'Auszug von Caro' }).click()
  await page.getByLabel('Letzter Tag in der WG').fill(day(-1))
  await save(page).click()
  await expect(page.getByRole('heading', { name: 'Schlussabrechnung von Caro' })).toBeVisible()
  await expect(main(page)).toContainText('Caro schuldet der WG noch GeldCHF 45.00')
  await expect(main(page)).toContainText('Caro zahlt Ben CHF 30.00')
  await expect(main(page)).toContainText('Caro zahlt dir CHF 15.00')
  expect(await amounts()).toEqual([1500, 3000, -4500])
  await expect(page.getByRole('button', { name: 'Abrechnung abschliessen' })).toBeHidden()

  // Caro only sees the settlement and records one of the payments.
  await caro.page.goto('/')
  await expect(caro.page.getByRole('heading', { name: 'Deine Schlussabrechnung' })).toBeVisible()
  await expect(caro.page.getByRole('navigation').getByRole('link')).toHaveCount(1)
  await caro.page.getByRole('button', { name: 'Du zahlst Ben CHF 30.00: als bezahlt markieren' }).click()
  await expect(main(caro.page)).toContainText('Du schuldest der WG noch GeldCHF 15.00')

  await page.reload()
  await page.getByRole('button', { name: 'Caro zahlt dir CHF 15.00: als bezahlt markieren' }).click()
  await page.getByRole('button', { name: 'Abrechnung abschliessen' }).click()
  await page.getByRole('button', { name: 'Endgültig abschliessen?' }).click()
  await expect(main(page)).toContainText('Die Abrechnung ist abgeschlossen')
  await page.getByRole('list', { name: 'Buchungen' }).getByRole('link', { name: /Strom/ }).click()
  await expect(main(page)).toContainText('lässt sich diese Buchung nicht mehr ändern')
  await expect(page.getByRole('link', { name: 'Bearbeiten' })).toBeHidden()
})

test('Auszug: Ausgaben danach, zurücknehmen und die letzte Admin-Person', async ({ page, newPerson }) => {
  const { url, ben, caro, expense } = await flat(page, newPerson)
  await expense(ben, 3000, 'Fondue', { date: day(-2) })
  await page.goto(url(`/members/${caro.id}/exit`))
  await page.getByLabel('Letzter Tag in der WG').fill(day(-5))
  await save(page).click()
  await expect(alert(page)).toContainText('nach dem Auszug')
  await expect(page.getByRole('link', { name: /Fondue/ })).toBeVisible()
  await page.getByLabel('Letzter Tag in der WG').fill(day(20))
  await save(page).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Caro' })).toContainText('Zieht aus am')
  await page.getByRole('link', { name: 'Auszug von Caro' }).click()
  await page.getByRole('button', { name: 'Auszug zurücknehmen' }).click()
  await page.getByRole('button', { name: 'Wirklich zurücknehmen?' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Caro' })).not.toContainText('Zieht aus am')

  await page.getByRole('link', { name: 'Dein Auszug' }).click()
  await page.getByLabel('Letzter Tag in der WG').fill(day(10))
  await save(page).click()
  await expect(alert(page)).toContainText('Mach zuerst jemand anderen zum Admin')
})

test('wer als Letztes geht, wird gewarnt', async ({ page, newPerson }) => {
  const { url, anna, ben, caro, moveOut } = await flat(page, newPerson)
  await moveOut(ben, day(5))
  await moveOut(caro, day(5))
  await page.goto(url(`/members/${anna.id}/exit`))
  await page.getByLabel('Letzter Tag in der WG').fill(day(3))
  await expect(page.getByText('Danach wohnt niemand mehr hier')).toBeHidden()
  await page.getByLabel('Letzter Tag in der WG').fill(day(10))
  await expect(page.getByText('Danach wohnt niemand mehr hier')).toBeVisible()
})

test('Schulden abschreiben: zuerst die Vorschau, dann die Bestätigung', async ({ page, newPerson }) => {
  const { url, caro, caroOwes, moveOut, balances: amounts } = await flat(page, newPerson)
  await caroOwes()
  await moveOut(caro)
  await page.goto(url(`/members/${caro.id}/settlement`))
  await page.getByRole('link', { name: 'Schulden abschreiben' }).click()
  await expect(page.getByRole('textbox', { name: 'Betrag' })).toHaveValue('45.00')
  await page.getByRole('button', { name: 'Vorschau ansehen' }).click()
  const row = (name: string) => page.getByRole('row').filter({ hasText: name })
  await expect(row('Caro')).toContainText('schuldet CHF 45.00')
  await expect(row('Caro')).toContainText('ausgeglichen')
  await expect(row('Ben')).toContainText('bekommt CHF 7.50')
  await expect(row('Anna')).toContainText('schuldest CHF 7.50')
  expect(await amounts()).toEqual([1500, 3000, -4500])
  await page.getByRole('button', { name: 'CHF 45.00 abschreiben' }).click()
  await expect(page.getByRole('heading', { name: 'Schlussabrechnung von Caro' })).toBeVisible()
  expect(await amounts()).toEqual([-750, 750, 0])
})

test('auf das eigene Guthaben verzichten', async ({ page, newPerson }) => {
  const { url, caro, expense, moveOut, balances: amounts } = await flat(page, newPerson)
  await expense(caro, 3000, 'Abschiedsessen')
  await moveOut(caro)
  await page.goto(url(`/members/${caro.id}/settlement`))
  await expect(main(page)).toContainText('Nur Caro selbst kann auf das Guthaben verzichten')
  await caro.page.goto('/')
  await caro.page.getByRole('link', { name: 'Auf Guthaben verzichten' }).click()
  await caro.page.getByRole('button', { name: 'Vorschau ansehen' }).click()
  await caro.page.getByRole('button', { name: 'Auf CHF 20.00 verzichten' }).click()
  await expect(main(caro.page)).toContainText('Alles ausgeglichen')
  expect(await amounts()).toEqual([0, 0, 0])
})

test('RECURRING_OPEN beim Abschliessen führt zu den wiederkehrenden Ausgaben', async ({ page, newPerson }) => {
  const { url, caro, moveOut } = await flat(page, newPerson)
  await moveOut(caro)
  await page.goto(url(`/members/${caro.id}/settlement`))
  await page.route('**/close', (route) =>
    route.fulfill({ status: 409, json: { error: { code: 'RECURRING_OPEN', message: 'x', templates: [{ id: 'a', description: 'Miete' }] } } }),
  )
  await page.getByRole('button', { name: 'Abrechnung abschliessen' }).click()
  await page.getByRole('button', { name: 'Endgültig abschliessen?' }).click()
  await expect(alert(page)).toContainText('Miete')
  await page.getByRole('link', { name: 'Zu den wiederkehrenden Ausgaben' }).click()
  await expect(page.getByRole('heading', { name: 'Wiederkehrende Ausgaben' })).toBeVisible()
})

test('Miete als wiederkehrende Ausgabe anlegen, ändern und löschen', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  const now = new Date()
  const firstOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)
  await page.goto(url('/money'))
  await page.getByRole('link', { name: 'Wiederkehrende Ausgaben' }).click()
  await page.getByRole('link', { name: 'Wiederkehrende Ausgabe anlegen' }).click()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('2100')
  await page.getByLabel('Wofür?').fill('Miete')
  await page.getByLabel('Erste Buchung am').fill(firstOfMonth)
  await expect(page.getByText('Wird jeden Monat am 1. gebucht.')).toBeVisible()
  await save(page).dblclick()
  const list = page.getByRole('list', { name: 'Wiederkehrende Ausgaben' })
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(list).toContainText('Jeden Monat am 1.')
  await expect(list).toContainText('Nächste Buchung: 1. ')
  expect(await db('select id from recurring_expenses where household_id = $1', [hid])).toHaveLength(1)

  await page.goto(url())
  await expect(page.getByRole('region', { name: 'Als Nächstes' })).toContainText('Miete')
  await page.goto(url('/money/recurring'))
  await list.getByRole('link', { name: 'Miete bearbeiten' }).click()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('2200')
  await save(page).click()
  await expect(list).toContainText('CHF 2’200.00')
  await list.getByRole('link', { name: 'Miete bearbeiten' }).click()
  await page.getByRole('button', { name: 'Löschen' }).click()
  await page.getByRole('button', { name: 'Wirklich löschen?' }).click()
  await expect(page.getByText('Noch nichts Wiederkehrendes')).toBeVisible()
})

test('eine pausierte Vorlage nennt den Grund und lässt sich korrigieren und fortsetzen', async ({ page, newPerson }) => {
  const { hid, url, anna, ben, moveOut } = await flat(page, newPerson)
  await api(anna.context, 'POST', `/households/${hid}/recurring`, {
    id: randomUUID(),
    description: 'Internet',
    amount: 6000,
    payerId: ben.id,
    split: { mode: 'equal', memberIds: 'all' },
    rhythm: { unit: 'week', interval: 1 },
    startOn: day(1),
  })
  // Two dates have been missed since Ben left.
  await db(`update recurring_expenses set start_on = $2, paused_reason = 'PAYER_LEFT' where household_id = $1`, [hid, day(-10)])
  await moveOut(ben, day(-11))
  await page.goto(url('/money'))
  await page.getByRole('link', { name: 'Internet korrigieren' }).click()
  await expect(main(page)).toContainText('Ben wohnt nicht mehr hier')
  await expect(main(page)).toContainText('2 Termine')
  await page.getByRole('button', { name: 'Speichern und fortsetzen' }).click()
  await expect(alert(page)).toContainText('Wähle, wer bezahlt')
  await page.getByRole('group', { name: 'Bezahlt von' }).getByLabel('Anna').check()
  await page.getByRole('radio', { name: 'Nachtragen' }).check()
  await page.getByRole('button', { name: 'Speichern und fortsetzen' }).click()
  await expect(page.getByRole('list', { name: 'Wiederkehrende Ausgaben' })).toContainText('Nächste Buchung')
  expect(await db('select id from entries where household_id = $1', [hid])).toHaveLength(2)
})

test('mehr als 50 Buchungen und der direkte Link auf eine alte', async ({ page, newPerson }) => {
  const { url, anna, expense } = await flat(page, newPerson)
  const oldest = await expense(anna, 100, 'Die erste', { date: '2026-02-01' })
  for (let i = 0; i < 50; i++) await expense(anna, 100, `Nummer ${i}`)
  await page.goto(url('/money'))
  await expect(bookings(page).getByRole('listitem')).toHaveCount(50)
  await page.getByRole('button', { name: 'Ältere zeigen' }).click()
  await expect(bookings(page)).toContainText('Die erste')
  await page.goto(url(`/money/entries/${oldest.id}`))
  await expect(page.getByRole('heading', { name: 'Die erste' })).toBeVisible()
  await page.goto(url('/money/entries/00000000-0000-4000-8000-000000000000'))
  await expect(alert(page)).toContainText('gibt es nicht')
})
