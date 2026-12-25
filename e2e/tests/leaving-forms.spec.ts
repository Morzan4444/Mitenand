import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { day, flat, photo } from '../support/money.ts'
import { api, db, expect, test } from '../support/test.ts'

// Whoever leaves a form while it is being saved stays where they went, but everything that belongs
// to saving still happens.

const main = (page: Page) => page.getByRole('main')
const save = (page: Page) => page.getByRole('button', { name: 'Speichern', exact: true })
const wofuer = (page: Page) => page.getByLabel('Wofür?')

/** Holds back this write until `answer` is called; then resolves once the app has handled the answer. */
async function holdBack(page: Page, method: string, path: RegExp) {
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  await page.route(path, async (route) => {
    if (route.request().method() !== method) return route.fallback()
    await released
    return route.continue()
  })
  return {
    async answer() {
      const answered = page.waitForResponse((res) => res.request().method() === method && path.test(res.url()))
      release()
      expect((await answered).ok()).toBe(true)
      await page.waitForTimeout(500)
    },
  }
}

/** Goes to the form for a new payment, which none of these tests saves, and types something there. */
async function startTyping(page: Page) {
  await page.getByRole('navigation').getByRole('link', { name: 'Geld' }).click()
  await page.getByRole('link', { name: 'Zahlung erfassen' }).click()
  await expect(page.getByRole('heading', { name: 'Zahlung erfassen' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('12.35')
}
async function expectStillTyping(page: Page, url: string) {
  await expect(page).toHaveURL(url)
  await expect(page.getByRole('textbox', { name: 'Betrag' })).toHaveValue('12.35')
}

test('Ausgabe: Einkäufe und Fotos werden trotzdem erledigt, aber nur, was noch abgehakt ist', async ({ page, newPerson }) => {
  const { hid, url, ben } = await flat(page, newPerson)
  const [milk, bread] = [randomUUID(), randomUUID()]
  for (const [id, name] of [[milk, 'Milch'], [bread, 'Brot']]) {
    await api(page.context(), 'POST', `/households/${hid}/shopping`, { id, name })
    await api(page.context(), 'PATCH', `/households/${hid}/shopping/${id}`, { checked: true })
  }
  await page.goto(url('/lists/shopping'))
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await expect(wofuer(page)).toHaveValue(/Milch/)
  await page.getByRole('textbox', { name: 'Betrag' }).fill('7.50')
  await page.getByLabel('Aus Galerie wählen').setInputFiles([photo('a.png')])
  const { answer } = await holdBack(page, 'POST', /\/expenses$/)
  await save(page).click()
  await startTyping(page)
  await api(ben.context, 'PATCH', `/households/${hid}/shopping/${bread}`, { checked: false })
  await page.waitForTimeout(500)
  await answer()
  await expectStillTyping(page, url('/money/payment'))
  const stored = async () => {
    const { items } = await api<{ items: { name: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
    return items.map(({ name }) => name)
  }
  await expect.poll(stored).toEqual(['Brot'])
  await expect.poll(() => db('select id from receipts where household_id = $1', [hid])).toHaveLength(1)
  await main(page).getByRole('link', { name: 'Zurück' }).click()
  await expect(page.getByRole('list', { name: 'Buchungen' })).toContainText('CHF 7.50')
})

test('Ausgabe ändern und löschen', async ({ page, newPerson }) => {
  const { url, anna, expense } = await flat(page, newPerson)
  const { id } = await expense(anna, 9000, 'Einkauf')
  await page.goto(url(`/money/entries/${id}/edit`))
  await wofuer(page).fill('Grosseinkauf')
  const change = await holdBack(page, 'PUT', /\/entries\//)
  await save(page).click()
  await startTyping(page)
  await change.answer()
  await expectStillTyping(page, url('/money/payment'))

  await page.goto(url(`/money/entries/${id}`))
  await expect(page.getByRole('heading', { name: 'Grosseinkauf' })).toBeVisible()
  const removal = await holdBack(page, 'DELETE', /\/entries\//)
  await page.getByRole('button', { name: 'Löschen' }).click()
  await page.getByRole('button', { name: 'Wirklich löschen?' }).click()
  await startTyping(page)
  await removal.answer()
  await expectStillTyping(page, url('/money/payment'))
})

test('Zahlung und wiederkehrende Ausgabe', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  await page.goto(url('/money/payment'))
  await page.getByRole('group', { name: 'An wen?' }).getByLabel('Ben').check()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('20')
  const payment = await holdBack(page, 'POST', /\/payments$/)
  await save(page).click()
  // The same form again, but not the same visit.
  await startTyping(page)
  await payment.answer()
  await expectStillTyping(page, url('/money/payment'))
  expect(await db('select amount from entries where household_id = $1', [hid])).toEqual([{ amount: 2000 }])

  await page.goto(url('/money/recurring/new'))
  await page.getByRole('textbox', { name: 'Betrag' }).fill('50')
  await wofuer(page).fill('Internet')
  await page.getByLabel('Erste Buchung am').fill(day(3))
  const creation = await holdBack(page, 'POST', /\/recurring$/)
  await save(page).click()
  await startTyping(page)
  await creation.answer()
  await expectStillTyping(page, url('/money/payment'))

  const [{ id }] = await db('select id from recurring_expenses where household_id = $1', [hid])
  await page.goto(url(`/money/recurring/${id}`))
  await wofuer(page).fill('Internet und TV')
  const change = await holdBack(page, 'PATCH', /\/recurring\//)
  await save(page).click()
  await startTyping(page)
  await change.answer()
  await expectStillTyping(page, url('/money/payment'))
})

test('Auszug und neue WG', async ({ page, newPerson }) => {
  const { hid, url, caro } = await flat(page, newPerson)
  await page.goto(url(`/members/${caro.id}/exit`))
  await page.getByLabel('Letzter Tag').fill(day(-1))
  const exit = await holdBack(page, 'PUT', /\/exit$/)
  await save(page).click()
  await startTyping(page)
  await exit.answer()
  await expectStillTyping(page, url('/money/payment'))
  expect(await db('select id from memberships where household_id = $1 and left_on is not null', [hid])).toHaveLength(1)

  await page.goto('/households/new')
  await page.getByLabel('Name der WG').fill('WG Mondweg')
  const creation = await holdBack(page, 'POST', /\/households$/)
  await page.getByRole('button', { name: 'WG erstellen' }).click()
  await main(page).getByRole('link', { name: 'Zurück' }).click()
  await expect(page.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
  await startTyping(page)
  await creation.answer()
  await expectStillTyping(page, url('/money/payment'))
})

test('Mitglied: das wieder geöffnete Formular bleibt offen', async ({ page, newPerson }) => {
  const { url } = await flat(page, newPerson)
  await page.goto(url('/household'))
  const role = page.getByLabel('Rolle')
  await page.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await role.selectOption('admin')
  const change = await holdBack(page, 'PATCH', /\/members\//)
  await save(page).first().click()
  await page.getByRole('button', { name: 'Abbrechen' }).click()
  await page.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await page.getByLabel('Eingezogen am').fill('2026-02-03')
  await change.answer()
  await expect(page.getByLabel('Eingezogen am')).toHaveValue('2026-02-03')
})

test('Foto: ein anderes, das inzwischen offen ist, bleibt offen', async ({ page, newPerson }) => {
  const { hid, url, anna, expense } = await flat(page, newPerson)
  const { id } = await expense(anna, 9000, 'Einkauf')
  await page.goto(url(`/money/entries/${id}`))
  await page.getByLabel('Aus Galerie wählen').setInputFiles([photo('a.png'), photo('b.png')])
  const receipts = page.getByRole('button', { name: /^Beleg \d vergrössern$/ })
  await expect(receipts).toHaveCount(2)
  const removal = await holdBack(page, 'DELETE', /\/receipts\//)
  await receipts.first().click()
  await page.getByRole('button', { name: 'Foto löschen' }).click()
  await page.getByRole('button', { name: 'Wirklich löschen?' }).click()
  await page.getByRole('button', { name: 'Schliessen' }).click()
  await receipts.last().click()
  await removal.answer()
  await expect(receipts).toHaveCount(1)
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await db('select id from receipts where household_id = $1', [hid])).toHaveLength(1)
})
