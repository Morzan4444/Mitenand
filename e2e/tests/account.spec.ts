import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { day, flat } from '../support/money.ts'
import { check } from '../support/screens.ts'
import { api, db, expect, PASSWORD, signUp, test } from '../support/test.ts'

const main = (page: Page) => page.getByRole('main')
const alert = (page: Page) => page.getByRole('alert')

/** Up to the last question, and past it. */
async function deleteAccount(page: Page, password = PASSWORD) {
  await page.getByLabel('Passwort', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Weiter' }).click()
  await page.getByRole('button', { name: 'Konto endgültig löschen' }).click()
}

test('die eigenen Daten als Datei herunterladen', async ({ page }) => {
  const { email } = await signUp(page.context(), 'Anna')
  await page.goto('/account')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Daten herunterladen' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^mitenand-export-\d{4}-\d\d-\d\d\.json$/)
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toMatchObject({ profile: { email, name: 'Anna' }, households: [] })
  await expect(page.getByText('Die Datei ist bei deinen Downloads.')).toBeVisible()
  await check(page, 'account-export')

  let requests = 0
  await page.route('**/me/export', (route) => {
    requests++
    return route.fulfill({ status: 429, json: { error: { code: 'TOO_MANY_REQUESTS', message: 'x' } } })
  })
  await page.getByRole('button', { name: 'Daten herunterladen' }).click()
  await expect(alert(page)).toContainText('In einer Stunde geht es wieder')
  expect(requests).toBe(1)
})

test('Listen: der Export enthält das Eigene, und nach dem Löschen bleibt es ohne Namen für die anderen', async ({ page, newPerson }) => {
  test.slow()
  const { hid, url, anna, caro } = await flat(page, newPerson)
  const add = (path: string, content: object, by = caro) =>
    api(by.context, 'POST', `/households/${hid}/${path}`, { id: randomUUID(), ...content })
  await add('shopping', { name: 'Milch', quantity: '2 l' })
  await add('shopping', { name: 'Annas Brot' }, anna)
  await add('tasks', { title: 'Altglas wegbringen', note: 'bis\n20 Uhr', assigneeId: caro.id, dueOn: day(1) }, anna)
  await add('tasks', { title: 'Annas Aufgabe', assigneeId: anna.id }, anna)
  const own = caro.page
  await own.goto(url('/lists/shopping'))
  await expect(main(own)).toContainText('Milch')

  await own.goto('/account')
  const download = own.waitForEvent('download')
  await own.getByRole('button', { name: 'Daten herunterladen' }).click()
  const text = await readFile(await (await download).path(), 'utf8')
  const [me, other] = [{ name: 'Caro', me: true }, { name: 'Anna', me: false }]
  expect(JSON.parse(text).households).toMatchObject([
    {
      shopping: [{ name: 'Milch', quantity: '2 l' }],
      tasks: [{ title: 'Altglas wegbringen', note: 'bis\n20 Uhr', assignee: me, dueOn: day(1), createdBy: other, doneAt: null }],
    },
  ])
  expect(text).not.toMatch(/Annas (Brot|Aufgabe)/)

  await own.goto('/account/delete')
  await deleteAccount(own)
  await expect(own.getByRole('heading', { name: 'Dein Konto ist gelöscht' })).toBeVisible()
  expect(await own.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])

  await page.goto(url('/lists/shopping'))
  await expect(page.getByRole('checkbox', { name: 'Milch 2 l' })).toBeVisible()
  await page.goto(url('/lists/tasks'))
  const task = page.getByRole('list', { name: 'Offen' }).getByRole('listitem').filter({ hasText: 'Altglas wegbringen' })
  await expect(task).toBeVisible()
  await expect(main(page)).not.toContainText('Caro')
  await page.getByRole('checkbox', { name: 'Altglas wegbringen' }).click()
  await expect(task).toHaveCount(0)
})

test('Konto löschen: zuerst die Folgen und der offene Saldo, dann Passwort und Bestätigung', async ({ page, newPerson }) => {
  test.slow()
  const { hid, url, caro, caroOwes } = await flat(page, newPerson)
  await caroOwes()
  const own = caro.page
  await own.goto(url())
  await expect(own.getByText('Du schuldest')).toBeVisible()
  await own.goto('/account')
  await own.getByRole('link', { name: 'Konto löschen' }).click()
  await expect(main(own)).toContainText('Ehemaliges Mitglied')
  await expect(main(own)).toContainText('Beschreibungen, die du geschrieben hast')
  await expect(own.getByRole('button', { name: 'Daten herunterladen' })).toBeVisible()
  await expect(own.getByRole('list', { name: 'Das ist bei dir noch offen' })).toContainText('Du schuldest CHF 45.00')
  await check(own, 'account-delete')

  await deleteAccount(own, 'falsches-passwort')
  await expect(alert(own)).toContainText('Es wurde nichts gelöscht')
  await own.getByLabel('Passwort', { exact: true }).fill(PASSWORD)
  await own.getByRole('button', { name: 'Weiter' }).click()
  await check(own, 'account-delete-ask')
  await own.getByRole('button', { name: 'Abbrechen' }).click()
  await deleteAccount(own)
  await expect(own.getByRole('heading', { name: 'Dein Konto ist gelöscht' })).toBeVisible()
  await check(own, 'account-deleted')

  // Nothing is left in this browser.
  expect(await own.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  expect(await caro.context.cookies()).toEqual([])
  await own.goBack()
  await expect(own.getByText('WG Sonnenweg')).toHaveCount(0)
  await own.goto(url())
  await expect(own).toHaveURL('/login')

  // The others keep the balance, but not the name.
  await page.goto(url('/money'))
  await expect(page.getByRole('list', { name: 'Salden' })).toContainText('Ehemaliges Mitglied')
  await expect(main(page)).toContainText('schuldet CHF 45.00')
  await expect(main(page)).not.toContainText('Caro')
  await page.goto(url(`/members/${caro.id}/exit`))
  await page.getByRole('button', { name: 'Auszug zurücknehmen' }).click()
  await page.getByRole('button', { name: 'Wirklich zurücknehmen?' }).click()
  await expect(alert(page)).toContainText('hat ihr Konto gelöscht')
  expect(await db('select id from memberships where household_id = $1', [hid])).toHaveLength(3)
})

test('was dem Löschen im Weg steht, nennt die WG und führt dorthin', async ({ page, newPerson }) => {
  const { url, anna, ben, expense } = await flat(page, newPerson)
  await page.goto('/account/delete')
  await expect(page.getByRole('list', { name: 'Das ist bei dir noch offen' })).toContainText('Alles ausgeglichen')
  await deleteAccount(page)
  await expect(alert(page)).toContainText('In «WG Sonnenweg» bist du die letzte Admin-Person')
  await check(page, 'account-delete-last-admin')
  await page.getByRole('link', { name: 'Zu den Mitgliedern von «WG Sonnenweg»' }).click()
  await expect(page).toHaveURL(url('/household'))

  await expense(anna, 9000, 'Skiweekend', { date: day(5) })
  await ben.page.goto('/account/delete')
  await deleteAccount(ben.page)
  await expect(alert(ben.page)).toContainText('In «WG Sonnenweg» gibt es Ausgaben mit dir')
  await check(ben.page, 'account-delete-expenses')
  await ben.page.getByRole('list', { name: 'Ausgaben nach dem Auszug' }).getByRole('link', { name: /Skiweekend/ }).click()
  await expect(ben.page.getByRole('heading', { name: 'Skiweekend' })).toBeVisible()
})

test('wer die WG öffnet, bewahrt sie vor dem Löschen, auch nach dem Auszug', async ({ page, newPerson }) => {
  const { hid, url, caro, moveOut } = await flat(page, newPerson)
  await moveOut(caro)
  const lastActivity = async () => {
    const [row] = await db('select last_activity_at from households where id = $1', [hid])
    return Date.now() - row.last_activity_at.getTime()
  }
  const day = 24 * 60 * 60 * 1000
  for (const visitor of [page, caro.page]) {
    await visitor.goto('/account')
    await db(`update households set last_activity_at = now() - interval '300 days' where id = $1`, [hid])
    // Like the link in the warning mail.
    await visitor.goto(url())
    await expect.poll(lastActivity).toBeLessThan(day)
  }
})

test('die Seite für den Betrieb gibt es nur für die Betreiber', async ({ page, newPerson }, { project }) => {
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/operator/')) requests.push(request.url())
  })
  const { url } = await flat(page, newPerson)
  await page.goto(url())
  await expect(page.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
  expect(requests).toEqual([])
  const answer = page.waitForResponse('**/operator/stats')
  await page.goto('/account')
  expect((await answer).status()).toBe(404)
  await expect(page.getByRole('link', { name: 'Konto löschen' })).toBeVisible()
  await expect(page.getByText('Betrieb')).toHaveCount(0)
  await page.goto('/operator')
  await expect(page.getByText('Betrieb')).toHaveCount(0)
  await expect(main(page)).toContainText('gibt es')
  expect(requests).toHaveLength(2)

  const operator = await newPerson()
  const { email } = await signUp(operator.context(), 'Operator')
  await db('update users set email = $1 where email = $2', [`operator-${project.name}@example.com`, email])
  await operator.goto('/account')
  await operator.getByRole('link', { name: 'Auslastung ansehen' }).click()
  await expect(main(operator)).toContainText(/WGs[\d’]+ von 500 \(\d+ Prozent\)/)
  await expect(main(operator)).toContainText('ohne Grenze')
  await expect(main(operator)).not.toContainText('Achtung')
  await check(operator, 'operator')

  await operator.route('**/operator/stats', (route) =>
    route.fulfill({
      json: {
        accounts: 1234,
        households: { used: 400, limit: 500, warning: true },
        receipts: {
          usedBytes: 4_000_000_000,
          largestHouseholdBytes: 262_144_000,
          limitPerHouseholdBytes: 262_144_000,
          householdsNearLimit: 2,
          warning: true,
        },
        storage: { used: 4_000_000_000, limit: 21_474_836_480, warning: false },
        emailsToday: { used: 20, limit: 200, waiting: 0, warning: false },
      },
    }),
  )
  await operator.reload()
  await expect(main(operator)).toContainText('Achtung: Mindestens 80 Prozent sind erreicht.400 von 500 (80 Prozent)')
  await expect(main(operator)).toContainText('Achtung: Die Grenze ist erreicht.250 MB von 250 MB (100 Prozent)')
  await expect(main(operator)).toContainText('Fotos aller WGs3.7 GB von 20 GB (18 Prozent)')
  await expect(main(operator)).toContainText('1’234 mit bestätigter Adresse')
  await check(operator, 'operator-warning')
})
