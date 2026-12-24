import { randomUUID } from 'node:crypto'
import type { Page, Route } from '@playwright/test'
import { day, flat, photo } from '../support/money.ts'
import { check } from '../support/screens.ts'
import { api, db, expect, test } from '../support/test.ts'

test.slow()

const open = async (page: Page, path: string, heading: string) => {
  await page.goto(path)
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
}
const picker = (page: Page) => page.getByLabel('Aus Galerie wählen')

test('Geld und Buchungen', async ({ page, newPerson }) => {
  const { hid, url, anna, ben, caro, expense, caroOwes } = await flat(page, newPerson)
  await open(page, url('/money'), 'Geld')
  await expect(page.getByText('Noch keine Buchungen')).toBeVisible()
  await check(page, 'money-empty')
  await caroOwes()
  await expense(ben, 123456, 'Neue Waschmaschine mit Lieferung, Montage und Entsorgung der alten')
  const deleted = await expense(caro, 1999, 'Doppelt erfasst')
  await api(anna.context, 'DELETE', `/households/${hid}/entries/${deleted.id}?version=1`)
  await api(anna.context, 'POST', `/households/${hid}/recurring`, {
    id: randomUUID(),
    description: 'Miete',
    amount: 210000,
    payerId: anna.id,
    split: { mode: 'equal', memberIds: 'all' },
    rhythm: { unit: 'month', interval: 1 },
    startOn: day(8),
  })
  await open(page, url(), 'WG Sonnenweg')
  await expect(page.getByText('Miete')).toBeVisible()
  await check(page, 'home-money')
  await open(page, url('/money'), 'Geld')
  await expect(page.getByText('Wocheneinkauf')).toBeVisible()
  await check(page, 'money-filled')
  await open(page, url('/money/deleted'), 'Gelöschte Buchungen')
  await expect(page.getByText('Doppelt erfasst')).toBeVisible()
  await check(page, 'deleted')
  await open(page, url('/money/payment'), 'Zahlung erfassen')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await check(page, 'payment-new')

  const { id } = await expense(anna, 9000, 'Raclette', {
    split: { mode: 'weights', weights: [{ memberId: anna.id, weight: 1 }, { memberId: caro.id, weight: 2 }] },
  })
  await open(page, url(`/money/entries/${id}`), 'Raclette')
  await picker(page).setInputFiles([photo('a.png'), photo('b.png')])
  await expect(page.getByRole('button', { name: 'Beleg 2 vergrössern' })).toBeVisible()
  await open(page, url(`/money/entries/${id}/edit`), 'Ausgabe bearbeiten')
  await page.getByLabel('Wofür?').fill('Raclette für alle')
  await api(ben.context, 'PUT', `/households/${hid}/entries/${id}`, {
    kind: 'expense',
    version: 1,
    date: day(-9),
    description: 'Raclette',
    amount: 8000,
    payerId: ben.id,
    split: { mode: 'equal', memberIds: [anna.id, ben.id] },
  })
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await check(page, 'edit-conflict')
  await page.getByRole('button', { name: 'Neuen Stand laden' }).click()
  await expect(page.getByText('Der neue Stand ist geladen')).toBeVisible()
  await check(page, 'edit-merged')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('heading', { name: 'Raclette für alle' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Verlauf' })).toContainText('Du hast am')
  await check(page, 'entry')
  await page.getByRole('button', { name: 'Beleg 1 vergrössern' }).click()
  await check(page, 'receipt')
})

test('Ausgabe erfassen', async ({ page, newPerson }) => {
  const { url } = await flat(page, newPerson)
  await open(page, url('/money/new'), 'Ausgabe erfassen')
  await check(page, 'expense-new')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await check(page, 'expense-invalid')
  await page.getByRole('textbox', { name: 'Betrag' }).fill('100')
  await page.getByLabel('Wofür?').fill('Fondue')
  await page.getByRole('radio', { name: 'Nach Anteilen' }).check()
  await check(page, 'expense-weights')
  await page.getByRole('radio', { name: 'Feste Beträge' }).check()
  await page.getByRole('group', { name: 'Beträge' }).getByLabel('Ben').fill('62.50')
  await picker(page).setInputFiles([
    photo('kassenzettel.png'),
    { name: 'IMG_4711.HEIC', mimeType: 'image/heic', buffer: Buffer.from('x') },
  ])
  await expect(page.getByText('Maximale Kompatibilität')).toBeVisible()
  await check(page, 'expense-exact')
  await page.getByRole('radio', { name: 'Gleichmässig' }).check()
  await page.route('**/receipts?*', (route) => route.abort())
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Keine Verbindung')).toBeVisible()
  await expect(page.getByText('Die Ausgabe ist gespeichert.')).toBeVisible()
  await check(page, 'expense-photo-failed')
  await page.getByRole('navigation').getByRole('link', { name: 'Start' }).click()
  await expect(page.getByRole('region', { name: 'Fotos nicht angekommen' })).toBeVisible()
  await check(page, 'photo-notice')
  await page.getByRole('link', { name: 'Dein Konto' }).click()
  await expect(page.getByRole('heading', { name: 'Dein Konto' })).toBeVisible()
  await check(page, 'photo-notice-account')
})

test('Auszug und Schlussabrechnung', async ({ page, newPerson }) => {
  const { url, anna, ben, caro, caroOwes, moveOut, expense } = await flat(page, newPerson)
  await caroOwes()
  await open(page, url(`/members/${caro.id}/exit`), 'Auszug von Caro')
  await page.getByLabel('Letzter Tag in der WG').fill(day(-20))
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await check(page, 'exit-expenses-after')
  await open(page, url(`/members/${anna.id}/exit`), 'Dein Auszug')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await check(page, 'exit-last-admin')

  await moveOut(ben, day(5))
  await open(page, url('/household'), 'Mitglieder')
  await expect(page.getByText('Zieht aus am')).toBeVisible()
  await check(page, 'household-leaving')
  await moveOut(caro)
  await open(page, url(`/members/${anna.id}/exit`), 'Dein Auszug')
  await page.getByLabel('Letzter Tag in der WG').fill(day(10))
  await check(page, 'exit-last-person')
  await open(page, url('/money'), 'Geld')
  await expect(page.getByRole('link', { name: 'Schlussabrechnung' })).toBeVisible()
  await check(page, 'money-moved-out')
  await open(page, url(`/members/${caro.id}/settlement`), 'Schlussabrechnung von Caro')
  await expect(page.getByRole('link', { name: 'Schulden abschreiben' })).toBeVisible()
  await check(page, 'settlement-debt')
  await open(caro.page, '/', 'Deine Schlussabrechnung')
  await check(caro.page, 'settlement-own')
  await open(page, url(`/members/${caro.id}/write-off`), 'Schulden abschreiben')
  await check(page, 'write-off')
  await page.getByRole('button', { name: 'Vorschau ansehen' }).click()
  await expect(page.getByRole('table')).toBeVisible()
  await check(page, 'write-off-preview')
  await page.getByRole('button', { name: 'CHF 45.00 abschreiben' }).click()
  await expect(page.getByRole('button', { name: 'Abrechnung abschliessen' })).toBeVisible()
  await check(page, 'settlement-even')
  await open(page, url(`/members/${caro.id}/write-off`), 'Schulden abschreiben')
  await expect(page.getByText('Hier ist nichts mehr offen')).toBeVisible()
  await check(page, 'write-off-nothing')

  await expense({ ...anna, id: caro.id }, 3000, 'Abschiedsessen')
  await caro.page.reload()
  await caro.page.getByRole('link', { name: 'Auf Guthaben verzichten' }).click()
  await caro.page.getByRole('button', { name: 'Vorschau ansehen' }).click()
  await check(caro.page, 'waive-preview')
})

test('Wiederkehrende Ausgaben', async ({ page, newPerson }) => {
  const { hid, url, anna, ben, moveOut } = await flat(page, newPerson)
  await open(page, url('/money/recurring'), 'Wiederkehrende Ausgaben')
  await expect(page.getByText('Noch nichts Wiederkehrendes')).toBeVisible()
  await check(page, 'recurring-empty')
  await open(page, url('/money/recurring/new'), 'Wiederkehrende Ausgabe anlegen')
  await check(page, 'recurring-new')
  for (const [description, unit, interval] of [['Internet', 'week', 1], ['Serafe', 'year', 1]] as const) {
    await api(anna.context, 'POST', `/households/${hid}/recurring`, {
      id: randomUUID(),
      description,
      amount: 6000,
      payerId: ben.id,
      split: { mode: 'equal', memberIds: 'all' },
      rhythm: { unit, interval },
      startOn: day(1),
    })
  }
  await db(
    `update recurring_expenses set start_on = $2, paused_reason = 'PAYER_LEFT'
     where household_id = $1 and description = 'Internet'`,
    [hid, day(-10)],
  )
  await moveOut(ben, day(-11))
  await open(page, url('/money/recurring'), 'Wiederkehrende Ausgaben')
  await expect(page.getByText('ist pausiert')).toBeVisible()
  await check(page, 'recurring')
  await page.getByRole('link', { name: 'Internet korrigieren' }).click()
  await page.getByRole('button', { name: 'Speichern und fortsetzen' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await check(page, 'recurring-paused')
})

test('nach einer verlorenen Antwort', async ({ page, newPerson }) => {
  const { hid, url, ben } = await flat(page, newPerson)
  const loseAnswer = async (route: Route) => {
    await route.fetch()
    return route.abort()
  }
  for (const reason of ['booked', 'changed']) {
    await open(page, url('/money/recurring/new'), 'Wiederkehrende Ausgabe anlegen')
    await page.route(/\/recurring$/, loseAnswer, { times: 1 })
    await page.getByRole('textbox', { name: 'Betrag' }).fill('50')
    await page.getByLabel('Wofür?').fill(reason)
    await page.getByRole('button', { name: 'Speichern' }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    if (reason === 'changed') {
      const [{ id }] = await db('select id from recurring_expenses where household_id = $1 and description = $2', [hid, reason])
      await api(ben.context, 'PATCH', `/households/${hid}/recurring/${id}`, { amount: 7000 })
    }
    await page.getByLabel('Wofür?').fill('Internet')
    await page.getByRole('button', { name: 'Speichern' }).click()
    await expect(page.getByText(reason === 'booked' ? 'sind damit gebucht' : 'Jemand anderes hat sie')).toBeVisible()
    await check(page, `recurring-${reason}`)
  }
})

test('ohne Verbindung sagt jede Seite, was los ist', async ({ page, newPerson }) => {
  const { url, anna, caro, expense, caroOwes, moveOut } = await flat(page, newPerson)
  const { id } = await expense(anna, 9000, 'Raclette')
  await caroOwes()
  await moveOut(caro)
  // The household itself is known; everything inside of it fails.
  await page.route(/\/households\/[^/]+\/.+/, (route) => (route.request().url().includes('/api/') ? route.abort() : route.continue()))
  const paths = [
    ...['', '/money', '/money/new', '/money/payment', '/money/deleted', '/money/recurring', '/money/recurring/new'],
    ...[`/money/entries/${id}`, `/money/entries/${id}/edit`, `/money/recurring/${id}`],
    ...['exit', 'settlement', 'write-off'].map((path) => `/members/${caro.id}/${path}`),
  ]
  for (const path of paths) {
    await page.goto(url(path))
    await expect(page.getByRole('alert').first(), path).toContainText('Keine Verbindung', { timeout: 10_000 })
    await expect(page.getByRole('button', { name: 'Nochmals versuchen' }), path).toHaveCount(1)
  }
  await check(page, 'offline-household')

  // Known data stays, and says that it may be outdated.
  await page.unrouteAll()
  await open(page, url('/money'), 'Geld')
  await expect(page.getByText('Raclette')).toBeVisible()
  await page.route('**/api/**', (route) => route.abort())
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 10_100)))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
  await expect(page.getByRole('alert')).toContainText('Du siehst den letzten bekannten Stand.', { timeout: 15_000 })
  await expect(page.getByText('Raclette')).toBeVisible()
  await check(page, 'money-outdated')
})
