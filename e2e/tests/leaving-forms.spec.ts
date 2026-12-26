import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { day, flat, photo } from '../support/money.ts'
import { api, db, expect, mailLink, newEmail, PASSWORD, signUp, test } from '../support/test.ts'

// Whoever leaves a form while it is being saved stays where they went, but everything that belongs
// to saving still happens.

const main = (page: Page) => page.getByRole('main')
const save = (page: Page) => page.getByRole('button', { name: 'Speichern', exact: true })
const wofuer = (page: Page) => page.getByLabel('Wofür?')

/**
 * Holds back this write until `answer` is called. Afterwards, wait for something that the app only
 * shows once it has handled the answer: too early, nobody would have been pulled away yet.
 */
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
    },
  }
}

/** Goes to the overview, which shows what each of these writes changes. */
async function goHome(page: Page) {
  await page.getByRole('navigation').getByRole('link', { name: 'Start' }).click()
  await expect(balance(page)).toBeVisible()
}
const balance = (page: Page) => page.getByRole('region', { name: 'Dein Saldo' })
const next = (page: Page) => page.getByRole('region', { name: 'Als Nächstes' })

/** Types something into the form for a new payment, which none of these tests saves. */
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
  await answer()
  const stored = async () => {
    const { items } = await api<{ items: { name: string }[] }>(page.context(), 'GET', `/households/${hid}/shopping`)
    return items.map(({ name }) => name)
  }
  await expect.poll(stored).toEqual(['Brot'])
  await expect.poll(() => db('select id from receipts where household_id = $1', [hid])).toHaveLength(1)
  await expectStillTyping(page, url('/money/payment'))
  await main(page).getByRole('link', { name: 'Zurück' }).click()
  await expect(page.getByRole('list', { name: 'Buchungen' })).toContainText('CHF 7.50')
})

test('Ausgabe ändern und löschen', async ({ page, newPerson }) => {
  const { url, anna, expense } = await flat(page, newPerson)
  const { id } = await expense(anna, 9000, 'Einkauf')
  await page.goto(url(`/money/entries/${id}/edit`))
  await page.getByRole('textbox', { name: 'Betrag' }).fill('120')
  const change = await holdBack(page, 'PUT', /\/entries\//)
  await save(page).click()
  await goHome(page)
  await change.answer()
  await expect(balance(page)).toContainText('CHF 80.00')
  await expect(page).toHaveURL(url())

  await page.goto(url(`/money/entries/${id}`))
  await expect(page.getByRole('heading', { name: 'Einkauf' })).toBeVisible()
  const removal = await holdBack(page, 'DELETE', /\/entries\//)
  await page.getByRole('button', { name: 'Löschen' }).click()
  await page.getByRole('button', { name: 'Wirklich löschen?' }).click()
  await goHome(page)
  await removal.answer()
  await expect(balance(page)).not.toContainText('CHF')
  await expect(page).toHaveURL(url())
})

test('Zahlung und wiederkehrende Ausgabe', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  await page.goto(url('/money/payment'))
  await page.getByRole('group', { name: 'An wen?' }).getByLabel('Ben').check()
  await page.getByRole('textbox', { name: 'Betrag' }).fill('20')
  const payment = await holdBack(page, 'POST', /\/payments$/)
  await save(page).click()
  await goHome(page)
  await payment.answer()
  await expect(balance(page)).toContainText('CHF 20.00')
  await expect(page).toHaveURL(url())
  expect(await db('select amount from entries where household_id = $1', [hid])).toEqual([{ amount: 2000 }])

  await page.goto(url('/money/recurring/new'))
  await page.getByRole('textbox', { name: 'Betrag' }).fill('50')
  await wofuer(page).fill('Internet')
  await page.getByLabel('Erste Buchung am').fill(day(3))
  const creation = await holdBack(page, 'POST', /\/recurring$/)
  await save(page).click()
  await goHome(page)
  await creation.answer()
  await expect(next(page)).toContainText('CHF 50.00')
  await expect(page).toHaveURL(url())

  const [{ id }] = await db('select id from recurring_expenses where household_id = $1', [hid])
  await page.goto(url(`/money/recurring/${id}`))
  await page.getByRole('textbox', { name: 'Betrag' }).fill('60')
  const change = await holdBack(page, 'PATCH', /\/recurring\//)
  await save(page).click()
  await goHome(page)
  await change.answer()
  await expect(next(page)).toContainText('CHF 60.00')
  await expect(page).toHaveURL(url())
})

test('Auszug und neue WG', async ({ page, newPerson }) => {
  const { hid, url, caro } = await flat(page, newPerson)
  await page.goto(url(`/members/${caro.id}/exit`))
  await page.getByLabel('Letzter Tag').fill(day(-1))
  const exit = await holdBack(page, 'PUT', /\/exit$/)
  await save(page).click()
  await goHome(page)
  await exit.answer()
  await expect(page.getByRole('region', { name: 'Wer hier wohnt' })).not.toContainText('Caro')
  await expect(page).toHaveURL(url())
  expect(await db('select id from memberships where household_id = $1 and left_on is not null', [hid])).toHaveLength(1)

  await page.goto('/households/new')
  await page.getByLabel('Name der WG').fill('WG Mondweg')
  const creation = await holdBack(page, 'POST', /\/households$/)
  await page.getByRole('button', { name: 'WG erstellen' }).click()
  await main(page).getByRole('link', { name: 'Zurück' }).click()
  await expect(page.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
  await page.getByRole('link', { name: /WG wechseln/ }).click()
  await creation.answer()
  await expect(main(page)).toContainText('WG Mondweg')
  await expect(page).toHaveURL('/households')
})

test('Auszug: solange gespeichert wird, bleibt das Datum, und danach geht es weiter', async ({ page, newPerson }) => {
  const { url, caro } = await flat(page, newPerson)
  await page.goto(url(`/members/${caro.id}/exit`))
  const leftOn = page.getByLabel('Letzter Tag')
  await leftOn.fill(day(-1))
  const exit = await holdBack(page, 'PUT', /\/exit$/)
  await save(page).click()
  await expect(leftOn).not.toBeEditable()
  await exit.answer()
  await expect(page).toHaveURL(url(`/members/${caro.id}/settlement`))
  await expect(page.getByRole('status').filter({ hasText: 'Alle bisherigen Einladungslinks gelten nicht mehr' })).toBeVisible()
})

test('Konto bestätigen: wer schon anderswo ist, ist danach angemeldet und bleibt dort', async ({ page, context }) => {
  const email = newEmail('anna')
  await api(context, 'POST', '/auth/register', { email, name: 'Anna', password: PASSWORD })
  // Learns of the new session from the first window, after that one has taken it over.
  const other = await context.newPage()
  await other.goto('/login')
  await page.goto(await mailLink(email))
  await page.getByLabel('Passwort').fill(PASSWORD)
  const verification = await holdBack(page, 'POST', /\/auth\/verify$/)
  await page.getByRole('button', { name: 'Bestätigen' }).click()
  await page.getByRole('link', { name: 'Mitenand' }).click()
  await page.getByRole('link', { name: 'Passwort vergessen?' }).click()
  await expect(page.getByRole('heading', { name: 'Passwort vergessen' })).toBeVisible()
  await page.getByLabel('E-Mail').fill('ben@example.com')
  await verification.answer()
  await expect(other.getByRole('heading', { name: 'Hallo Anna' })).toBeVisible()
  await expect(page).toHaveURL('/forgot')
  await expect(page.getByLabel('E-Mail')).toHaveValue('ben@example.com')
  await page.getByRole('link', { name: 'Mitenand' }).click()
  await expect(page.getByRole('heading', { name: 'Hallo Anna' })).toBeVisible()
})

test('Passwort zurücksetzen: wer schon anderswo ist, meldet sich neu an und kommt dorthin zurück', async ({ page, context }) => {
  const { email } = await signUp(context, 'Anna')
  await api(context, 'POST', '/auth/forgot', { email })
  await expect.poll(() => mailLink(email)).toMatch(/^\/reset#/)
  await page.goto(await mailLink(email))
  await page.getByLabel('Neues Passwort').fill('ein-ganz-neues-passwort')
  const reset = await holdBack(page, 'POST', /\/auth\/reset$/)
  await page.getByRole('button', { name: 'Passwort setzen' }).click()
  await page.getByRole('link', { name: 'Mitenand' }).click()
  await page.getByRole('link', { name: 'WG erstellen' }).click()
  await expect(page.getByLabel('Name der WG')).toBeVisible()
  await reset.answer()
  // The server has ended all sessions.
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
  await page.getByLabel('E-Mail').fill(email)
  await page.getByLabel('Passwort').fill('ein-ganz-neues-passwort')
  await page.getByRole('button', { name: 'Anmelden' }).click()
  await expect(page.getByLabel('Name der WG')).toBeVisible()
  await expect(page).toHaveURL('/households/new')
})

test('Mitglied: das wieder geöffnete Formular bleibt offen', async ({ page, newPerson }) => {
  const { url } = await flat(page, newPerson)
  await page.goto(url('/household'))
  const role = page.getByLabel('Rolle')
  const ben = page.getByRole('list', { name: 'Mitglieder' }).getByRole('listitem').filter({ hasText: 'Ben' })
  await page.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await role.selectOption('admin')
  const change = await holdBack(page, 'PATCH', /\/members\//)
  await save(page).first().click()
  await page.getByRole('button', { name: 'Abbrechen' }).click()
  await page.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await page.getByLabel('Eingezogen am').fill('2026-02-03')
  await change.answer()
  await expect(ben.getByText('Admin · ')).toBeVisible()
  await expect(page.getByLabel('Eingezogen am')).toHaveValue('2026-02-03')
  await page.getByRole('button', { name: 'Abbrechen' }).click()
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
