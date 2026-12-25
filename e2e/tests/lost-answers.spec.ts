import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { day, flat, photo } from '../support/money.ts'
import { check } from '../support/screens.ts'
import { api, db, expect, test } from '../support/test.ts'

const main = (page: Page) => page.getByRole('main')
const alert = (page: Page) => page.getByRole('alert')
const save = (page: Page) => page.getByRole('button', { name: 'Speichern', exact: true })
const resume = (page: Page) => page.getByRole('button', { name: 'Speichern und fortsetzen' })
const amount = (page: Page) => page.getByRole('textbox', { name: 'Betrag' })
const templates = (page: Page) => page.getByRole('list', { name: 'Wiederkehrende Ausgaben' })
const picker = (page: Page) => page.getByLabel('Aus Galerie wählen')
const receipt = (page: Page, number: number) => page.getByRole('button', { name: `Beleg ${number} vergrössern` })

/** The next request of this kind arrives, but its answer gets lost. */
async function loseAnswer(page: Page, method: string, path: RegExp) {
  let lost = false
  await page.route(path, async (route) => {
    if (lost || route.request().method() !== method) return route.fallback()
    lost = true
    await route.fetch()
    return route.abort()
  })
}

type Flat = Awaited<ReturnType<typeof flat>>
const addTemplate = ({ hid, anna }: Flat, more: object) =>
  api<{ id: string }>(anna.context, 'POST', `/households/${hid}/recurring`, {
    id: randomUUID(),
    description: 'Internet',
    amount: 6000,
    payerId: anna.id,
    split: { mode: 'equal', memberIds: 'all' },
    rhythm: { unit: 'week', interval: 1 },
    startOn: day(1),
    ...more,
  })

test.describe('Wiederkehrende Ausgaben', () => {
  test('ein abgelehntes Fortsetzen speichert nichts, und der Hinweis passt zur Pause', async ({ page, newPerson }) => {
    const wg = await flat(page, newPerson)
    const { hid, url, ben, caro, moveOut } = wg
    const { id } = await addTemplate(wg, { payerId: ben.id })
    await db(`update recurring_expenses set start_on = $2, paused_reason = 'PAYER_LEFT' where household_id = $1`, [hid, day(-10)])
    await moveOut(ben, day(-11))
    // Not there yet on the missed dates.
    await db('update memberships set joined_on = $2 where id = $1', [caro.id, day(-1)])
    await page.goto(url(`/money/recurring/${id}`))
    await expect(main(page)).toContainText('Nachgetragene Termine werden mit den neuen Angaben gebucht')
    await expect(main(page)).not.toContainText('bleibt bei den alten Angaben')
    await page.getByRole('group', { name: 'Bezahlt von' }).getByLabel('Caro').check()
    await amount(page).fill('90')
    await resume(page).click()
    await expect(alert(page)).toContainText('wohnte die zahlende Person nicht hier')
    const stored = () => db('select amount, paused_reason from recurring_expenses where household_id = $1', [hid])
    expect(await stored()).toEqual([{ amount: 6000, paused_reason: 'PAYER_LEFT' }])
    await amount(page).fill('60')
    await page.getByRole('radio', { name: 'Auslassen' }).check()
    await resume(page).click()
    await expect(templates(page)).toContainText('CHF 60.00')
    expect(await stored()).toEqual([{ amount: 6000, paused_reason: null }])
  })

  test('nach einer verlorenen Antwort gilt, was zuletzt im Formular steht', async ({ page, newPerson }) => {
    const wg = await flat(page, newPerson)
    const { id } = await addTemplate(wg, { amount: 100000 })
    await page.goto(wg.url(`/money/recurring/${id}`))
    await expect(main(page)).toContainText('bleibt bei den alten Angaben')
    await loseAnswer(page, 'PATCH', /\/recurring\//)
    await amount(page).fill('1100')
    await save(page).click()
    await expect(alert(page).first()).toContainText('Keine Verbindung')
    // Meanwhile somebody else changes something that was not touched here.
    await api(wg.ben.context, 'PATCH', `/households/${wg.hid}/recurring/${id}`, { description: 'Internet und TV' })
    await amount(page).fill('1000')
    await save(page).click()
    await expect(templates(page)).toContainText('CHF 1’000.00')
    await expect(templates(page)).toContainText('Internet und TV')
  })

  test('kam sie doch an, wird die Korrektur gespeichert', async ({ page, newPerson }) => {
    const { hid, url } = await flat(page, newPerson)
    await page.goto(url('/money/recurring/new'))
    await loseAnswer(page, 'POST', /\/recurring$/)
    await amount(page).fill('50')
    await page.getByLabel('Wofür?').fill('Internet')
    await page.getByLabel('Erste Buchung am').fill(day(3))
    await save(page).click()
    await expect(alert(page)).toContainText('Keine Verbindung')
    await amount(page).fill('55')
    await save(page).click()
    await expect(templates(page)).toContainText('CHF 55.00')
    expect(await db('select amount from recurring_expenses where household_id = $1', [hid])).toEqual([{ amount: 5500 }])
  })

  test('hat sie inzwischen jemand geändert, wird nichts überschrieben', async ({ page, newPerson }) => {
    const { hid, url, ben } = await flat(page, newPerson)
    await page.goto(url('/money/recurring/new'))
    await loseAnswer(page, 'POST', /\/recurring$/)
    await amount(page).fill('50')
    await page.getByLabel('Wofür?').fill('Internet')
    await page.getByLabel('Erste Buchung am').fill(day(3))
    await save(page).click()
    await expect(alert(page)).toContainText('Keine Verbindung')
    const [{ id }] = await db('select id from recurring_expenses where household_id = $1', [hid])
    await api(ben.context, 'PATCH', `/households/${hid}/recurring/${id}`, { amount: 7000 })
    await page.getByLabel('Wofür?').fill('Internet und TV')
    await save(page).click()
    await expect(main(page)).toContainText('Jemand anderes hat sie inzwischen geändert')
    await expect(amount(page)).toHaveValue('70.00')
    await expect(page.getByLabel('Wofür?')).toHaveValue('Internet und TV')
    await save(page).click()
    await expect(templates(page)).toContainText('CHF 70.00')
    await expect(templates(page)).toContainText('Internet und TV')
  })
})

test('hat die erste Fassung schon gebucht, sagt das die Seite, bevor die Korrektur gilt', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  await page.goto(url('/money/recurring/new'))
  await loseAnswer(page, 'POST', /\/recurring$/)
  await amount(page).fill('50')
  await page.getByLabel('Wofür?').fill('Internet')
  await save(page).click()
  await expect(alert(page)).toContainText('Keine Verbindung')
  await amount(page).fill('55')
  await save(page).click()
  await expect(main(page)).toContainText('die fälligen Ausgaben sind damit gebucht')
  await expect(amount(page)).toHaveValue('55.00')
  await save(page).click()
  await expect(templates(page)).toContainText('CHF 55.00')
  expect(await db('select amount from entries where household_id = $1', [hid])).toEqual([{ amount: 5000 }])
})

test.describe('Buchungen', () => {
  test('kam die erste Fassung einer Ausgabe an, werden Korrektur und Fotos zu ihr gespeichert', async ({ page, newPerson }) => {
    const { hid, url } = await flat(page, newPerson)
    await page.goto(url('/money/new'))
    await loseAnswer(page, 'POST', /\/expenses$/)
    await amount(page).fill('12.50')
    await page.getByLabel('Wofür?').fill('Brot')
    await save(page).click()
    await expect(alert(page)).toContainText('Keine Verbindung')
    await page.getByLabel('Wofür?').fill('Brot und Butter')
    await amount(page).fill('15')
    await picker(page).setInputFiles([photo('a.png')])
    await save(page).click()
    await expect(page.getByRole('heading', { name: 'Brot und Butter' })).toBeVisible()
    await expect(receipt(page, 1)).toBeVisible()
    await expect(main(page)).toContainText('CHF 15.00')
    expect(await db('select amount, version from entries where household_id = $1', [hid])).toEqual([{ amount: 1500, version: 2 }])
  })

  test('hat jemand die erste Fassung schon geändert, wird sie nicht überschrieben', async ({ page, newPerson }) => {
    const { hid, url, anna, ben, caro } = await flat(page, newPerson)
    await page.goto(url('/money/new'))
    await loseAnswer(page, 'POST', /\/expenses$/)
    await amount(page).fill('30')
    await page.getByLabel('Wofür?').fill('Brot')
    await picker(page).setInputFiles([photo('a.png')])
    await save(page).click()
    await expect(alert(page)).toContainText('Keine Verbindung')
    const [{ id }] = await db('select id from entries where household_id = $1', [hid])
    await api(ben.context, 'PUT', `/households/${hid}/entries/${id}`, {
      kind: 'expense',
      version: 1,
      date: day(),
      description: 'Brot',
      amount: 6000,
      payerId: anna.id,
      split: { mode: 'equal', memberIds: [anna.id, ben.id, caro.id] },
    })
    await page.getByLabel('Wofür?').fill('Brot und Butter')
    await save(page).click()
    await expect(alert(page)).toContainText('inzwischen geändert')
    await page.getByRole('button', { name: 'Neuen Stand laden' }).click()
    await expect(amount(page)).toHaveValue('60.00')
    await expect(page.getByLabel('Wofür?')).toHaveValue('Brot und Butter')
    await expect(main(page)).toContainText('Betrag: CHF 60.00 statt CHF 30.00')
    await save(page).click()
    await expect(page.getByRole('heading', { name: 'Brot und Butter' })).toBeVisible()
    await expect(receipt(page, 1)).toBeVisible()
    await expect(main(page)).toContainText('CHF 60.00')
  })

  test('dasselbe bei einer Zahlung', async ({ page, newPerson }) => {
    const { hid, url } = await flat(page, newPerson)
    await page.goto(url('/money/payment'))
    await loseAnswer(page, 'POST', /\/payments$/)
    await page.getByRole('group', { name: 'An wen?' }).getByLabel('Ben').check()
    await amount(page).fill('20')
    await save(page).click()
    await expect(alert(page)).toContainText('Keine Verbindung')
    await amount(page).fill('25')
    await save(page).click()
    await expect(page.getByRole('list', { name: 'Buchungen' })).toContainText('CHF 25.00')
    expect(await db('select amount from entries where household_id = $1', [hid])).toEqual([{ amount: 2500 }])
  })

  test('die eigene Änderung nochmals zu speichern, gilt nicht als Änderung von anderen', async ({ page, newPerson }) => {
    const { hid, url, anna, expense } = await flat(page, newPerson)
    const { id } = await expense(anna, 9000, 'Einkauf')
    await page.goto(url(`/money/entries/${id}/edit`))
    await loseAnswer(page, 'PUT', /\/entries\//)
    await amount(page).fill('60')
    await save(page).click()
    await expect(alert(page).first()).toContainText('Keine Verbindung')
    await page.getByLabel('Wofür?').fill('Grosseinkauf')
    await save(page).click()
    await expect(page.getByRole('heading', { name: 'Grosseinkauf' })).toBeVisible()
    expect(await db('select amount, version from entries where household_id = $1', [hid])).toEqual([{ amount: 6000, version: 3 }])
  })

  test('nach dem Ändern steht sofort der neue Betrag da', async ({ page, newPerson }) => {
    const { url, anna, expense } = await flat(page, newPerson)
    const { id } = await expense(anna, 9000, 'Einkauf')
    await page.goto(url(`/money/entries/${id}/edit`))
    await amount(page).fill('60')
    // Whatever is loaded afterwards never arrives.
    await page.route(/\/entries\/[^/]+$/, (route) => (route.request().method() === 'GET' ? undefined : route.continue()))
    await save(page).click()
    await expect(page.getByRole('heading', { name: 'Einkauf' })).toBeVisible()
    // Not the line of the history.
    await expect(main(page).getByText('CHF 60.00', { exact: true })).toBeVisible()
  })
})

test('Salden stimmen auch, wenn die Antwort auf «bezahlt» verloren geht', async ({ page, newPerson }) => {
  const { url, caroOwes } = await flat(page, newPerson)
  await caroOwes()
  await page.goto(url('/money'))
  await loseAnswer(page, 'POST', /\/payments$/)
  await page.getByRole('button', { name: 'Caro zahlt dir CHF 15.00: als bezahlt markieren' }).click()
  await expect(main(page)).toContainText('Alles ausgeglichen')
})

test('kam die Abschreibung doch an, führt die Seite zurück zur Schlussabrechnung', async ({ page, newPerson }) => {
  const { url, caro, caroOwes, moveOut } = await flat(page, newPerson)
  await caroOwes()
  await moveOut(caro)
  await page.goto(url(`/members/${caro.id}/write-off`))
  await loseAnswer(page, 'POST', /\/write-off$/)
  await page.getByRole('button', { name: 'Vorschau ansehen' }).click()
  await page.getByRole('button', { name: 'CHF 45.00 abschreiben' }).click()
  await expect(main(page)).toContainText('Hier ist nichts mehr offen')
  await page.getByRole('link', { name: 'Zur Schlussabrechnung' }).click()
  await expect(main(page)).toContainText('Alles ausgeglichen')
})

test('Abschliessen ohne Verbindung meldet das sofort', async ({ page, newPerson }) => {
  const { url, caro, moveOut } = await flat(page, newPerson)
  await moveOut(caro)
  await page.goto(url(`/members/${caro.id}/settlement`))
  await page.getByRole('button', { name: 'Abrechnung abschliessen' }).click()
  await page.route('**/api/**', (route) => route.abort())
  await page.getByRole('button', { name: 'Endgültig abschliessen?' }).click()
  await expect(alert(page).first()).toContainText('Keine Verbindung', { timeout: 1500 })
})

test.describe('Meldungen', () => {
  test('«Gespeichert» kommt beim Neuladen nicht wieder', async ({ page, newPerson }) => {
    const { url } = await flat(page, newPerson)
    await page.goto(url('/money/new'))
    await amount(page).fill('5')
    await page.getByLabel('Wofür?').fill('Milch')
    await save(page).click()
    await expect(page.getByText('Gespeichert')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('list', { name: 'Buchungen' })).toContainText('Milch')
    await expect(page.getByText('Gespeichert')).toHaveCount(0)
  })

  test('misslingt «Ältere zeigen», steht das einmal da', async ({ page, newPerson }) => {
    const { url, anna, expense } = await flat(page, newPerson)
    for (let i = 0; i < 51; i++) await expense(anna, 100, `Nummer ${i}`)
    await page.goto(url('/money'))
    await page.route(/cursor=/, (route) => route.abort())
    await page.getByRole('button', { name: 'Ältere zeigen' }).click()
    await expect(alert(page)).toHaveCount(1, { timeout: 10_000 })
    await expect(alert(page)).toContainText('Keine Verbindung')
  })
})

test.describe('Fotos unterwegs', () => {
  test('wer die Seite wechselt, verliert kein Foto und erfährt, wenn eines nicht ankam', async ({ page, newPerson }) => {
    const { hid, url } = await flat(page, newPerson)
    await page.goto(url('/money/new'))
    let fail = () => {}
    let requests = 0
    await page.route('**/receipts?*', async (route) => {
      if (++requests > 1) return route.continue()
      await new Promise<void>((resolve) => (fail = resolve))
      return route.abort()
    })
    await amount(page).fill('20')
    await page.getByLabel('Wofür?').fill('Putzmittel')
    await picker(page).setInputFiles([photo('a.png'), photo('b.png')])
    await save(page).click()
    await expect(page.getByRole('heading', { name: 'Putzmittel' })).toBeVisible()
    await expect(main(page)).toContainText('Die Ausgabe ist gespeichert')
    await expect.poll(() => requests).toBe(1)

    // Closing the window now asks first.
    const asked = page.waitForEvent('dialog')
    await page.close({ runBeforeUnload: true })
    const dialog = await asked
    expect(dialog.type()).toBe('beforeunload')
    await dialog.dismiss()

    await page.getByRole('navigation').getByRole('link', { name: 'Start' }).click()
    await expect(page.getByText('Fotos werden hochgeladen')).toBeVisible()
    fail()
    const notice = page.getByRole('region', { name: 'Foto nicht angekommen' })
    await expect(notice).toContainText('a.png')
    // The second one went on by itself.
    await expect.poll(() => db('select id from receipts where household_id = $1', [hid])).toHaveLength(1)
    await page.getByRole('link', { name: 'Mitenand' }).or(page.getByRole('link', { name: 'Dein Konto' })).first().click()
    await expect(notice).toBeVisible()
    await page.getByRole('button', { name: 'a.png nochmals hochladen' }).click()
    await expect(notice).toHaveCount(0)
    await expect.poll(() => db('select id from receipts where household_id = $1', [hid])).toHaveLength(2)
  })

  test('ist der Server voll, bleibt die Ausgabe, und das Foto lässt sich nur noch entfernen', async ({ page, newPerson }) => {
    const { hid, url } = await flat(page, newPerson)
    let requests = 0
    await page.route('**/receipts?*', (route) => {
      requests++
      return route.fulfill({ status: 409, json: { error: { code: 'SERVER_STORAGE_FULL', message: 'x' } } })
    })
    await page.goto(url('/money/new'))
    await amount(page).fill('20')
    await page.getByLabel('Wofür?').fill('Putzmittel')
    await picker(page).setInputFiles([photo('a.png')])
    await save(page).click()
    await expect(page.getByRole('list', { name: 'Fotos' })).toContainText('Auf diesem Server ist kein Platz mehr für Fotos.')
    await expect(page.getByRole('button', { name: 'a.png nochmals hochladen' })).toHaveCount(0)
    await page.getByRole('navigation').getByRole('link', { name: 'Start' }).click()
    const notice = page.getByRole('region', { name: 'Foto nicht angekommen' })
    await expect(notice).toContainText('kein Platz mehr')
    await expect(notice.getByRole('button')).toHaveCount(1)
    await notice.getByRole('button', { name: 'a.png entfernen' }).click()
    await expect(notice).toHaveCount(0)
    expect(requests).toBe(1)
    expect(await db('select id from entries where household_id = $1', [hid])).toHaveLength(1)
  })

  test('nach dem Abmelden ist nichts mehr davon da', async ({ page, newPerson }) => {
    const { url } = await flat(page, newPerson)
    await page.goto(url('/money/new'))
    await page.route('**/receipts?*', (route) => route.abort())
    await amount(page).fill('20')
    await page.getByLabel('Wofür?').fill('Putzmittel')
    await picker(page).setInputFiles([photo('a.png')])
    await save(page).click()
    await expect(page.getByRole('button', { name: 'a.png nochmals hochladen' })).toBeVisible()
    await page.getByRole('link', { name: 'Dein Konto' }).click()
    await expect(page.getByRole('region', { name: 'Foto nicht angekommen' })).toBeVisible()
    await page.getByRole('button', { name: 'Abmelden' }).click()
    await expect(page.getByRole('button', { name: 'Anmelden' })).toBeVisible()
    await expect(page.getByText('Foto nicht angekommen')).toHaveCount(0)
  })
})

test('die Löschseite nennt auch offene Schlussabrechnungen von früher', async ({ page, newPerson }) => {
  const { hid, caro, caroOwes, moveOut, anna } = await flat(page, newPerson)
  await caroOwes()
  await moveOut(caro)
  const { code } = await api<{ code: string }>(anna.context, 'POST', `/households/${hid}/invites`)
  await api(caro.context, 'POST', `/invites/${code}/accept`)
  await caro.page.goto('/account/delete')
  const open = caro.page.getByRole('list', { name: 'Das ist bei dir noch offen' })
  await expect(open).toContainText('Alles ausgeglichen')
  await check(caro.page, 'account-delete-earlier')
  await open.getByRole('link', { name: 'Frühere Schlussabrechnung: Du schuldest CHF 45.00' }).click()
  await expect(caro.page.getByRole('heading', { name: 'Schlussabrechnung' })).toBeVisible()
})
