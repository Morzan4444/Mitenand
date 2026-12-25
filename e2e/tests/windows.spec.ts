import type { Page } from '@playwright/test'
import { api, createHousehold, createInvite, db, expect, mailLink, newEmail, PASSWORD, signUp, test } from '../support/test.ts'

// Two windows side by side share the session cookie, and both stay visible: no visibilitychange.

/** Ben confirms his registration in this window, which replaces the session of whoever was signed in. */
async function benSignsIn(page: Page) {
  const email = newEmail('ben')
  await api(page.context(), 'POST', '/auth/register', { email, name: 'Ben', password: PASSWORD })
  await page.goto(await mailLink(email))
  await page.getByLabel('Passwort').fill(PASSWORD)
  await page.getByRole('button', { name: 'Bestätigen' }).click()
  await expect(page.getByRole('heading', { name: 'Hallo Ben' })).toBeVisible()
  return email
}
const nameOf = async (email: string) => (await db('select name from users where email = $1', [email]))[0]?.name

test('Annas offenes Formular ändert nicht den Namen von Ben', async ({ page: first, context }) => {
  const anna = await signUp(context, 'Anna')
  await first.goto('/account')
  await first.getByLabel('Name').fill('Annina')

  const ben = await benSignsIn(await context.newPage())
  const answer = first.waitForResponse((response) => response.request().method() === 'PATCH')
  await first.getByRole('button', { name: 'Speichern' }).click()
  await answer
  await expect(first.getByText(ben)).toBeVisible()
  await expect(first.getByLabel('Name')).toHaveValue('Ben')
  expect([await nameOf(anna.email), await nameOf(ben)]).toEqual(['Anna', 'Ben'])
})

test('«Du trittst als Anna bei» lässt nicht Ben beitreten', async ({ page: first, context, newPerson }) => {
  const host = (await newPerson()).context()
  await signUp(host, 'Chiara')
  const { code } = await createInvite(host, (await createHousehold(host, 'WG Sonnenweg')).id)
  await signUp(context, 'Anna')
  await first.goto(`/invite/${code}`)
  await expect(first.getByText('Du trittst als Anna bei.')).toBeVisible()

  const ben = await benSignsIn(await context.newPage())
  await expect(first.getByText('Du trittst als Ben bei.')).toBeVisible()
  const joined = await db('select from memberships m join users u on u.id = m.user_id where u.email = $1', [ben])
  expect(joined).toHaveLength(0)
})

test('Abmelden gilt in allen Fenstern', async ({ page: first, context }) => {
  await signUp(context, 'Anna')
  await first.goto('/account')
  await expect(first.getByLabel('Name')).toHaveValue('Anna')
  const second = await context.newPage()
  await second.goto('/account')
  await second.getByRole('button', { name: 'Abmelden' }).click()
  await expect(first.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible()
})

test('erhält das Fenster den Fokus, prüft es, wer angemeldet ist', async ({ page: first, context }) => {
  await signUp(context, 'Anna')
  await first.goto('/account')
  await expect(first.getByLabel('Name')).toHaveValue('Anna')
  // Not through the app, so nothing tells the window.
  await signUp(context, 'Ben')
  await first.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(first.getByLabel('Name')).toHaveValue('Ben')
})

test('erfährt ein Fenster nichts von der neuen Anmeldung, verhindert der Server die Änderung', async ({ page: first, context }) => {
  const anna = await signUp(context, 'Anna')
  await first.goto('/account')
  await first.getByLabel('Name').fill('Annina')
  // Not through the app, so nothing tells the window.
  const ben = await signUp(context, 'Ben')
  const answer = first.waitForResponse((response) => response.request().method() === 'PATCH')
  await first.getByRole('button', { name: 'Speichern' }).click()
  expect((await answer).status()).toBe(409)
  await expect(first.getByLabel('Name')).toHaveValue('Ben')
  expect([await nameOf(anna.email), await nameOf(ben.email)]).toEqual(['Anna', 'Ben'])
})
