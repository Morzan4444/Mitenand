import { check } from '../support/screens.ts'
import { api, createHousehold, createInvite, db, expect, signUp, test } from '../support/test.ts'

test('Seiten ohne Anmeldung', async ({ page, newPerson }) => {
  const anna = (await newPerson()).context()
  await signUp(anna, 'Anna')
  const { code } = await createInvite(anna, (await createHousehold(anna, 'WG Sonnenweg')).id)
  const visit = async (path: string, name: string) => {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await check(page, name)
  }
  await visit('/login', 'login')
  await page.getByLabel('E-Mail').fill('anna@example.com')
  await page.getByLabel('Passwort').fill('falsches-passwort')
  await page.getByRole('button', { name: 'Anmelden' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await check(page, 'login-error')
  await visit('/register', 'register')
  for (const [name, href] of [
    ['Impressum', 'https://example.com/impressum'],
    ['Datenschutz', 'https://example.com/datenschutz'],
    ['Quellcode', 'https://github.com/Morzan4444/Mitenand'],
  ] as const) {
    await expect(page.getByRole('contentinfo').getByRole('link', { name })).toHaveAttribute('href', href)
  }
  await page.route('**/api/v1/site', (route) =>
    route.fulfill({ json: { imprintUrl: null, privacyUrl: null, sourceUrl: 'https://example.com/source' } }),
  )
  await page.reload()
  await expect(page.getByRole('contentinfo').getByRole('link')).toHaveText(['Quellcode'])
  await page.unroute('**/api/v1/site')
  await page.getByRole('button', { name: 'Konto erstellen' }).click()
  await check(page, 'register-invalid')
  await visit('/forgot', 'forgot')
  await page.getByLabel('E-Mail').fill('niemand@example.com')
  await page.getByRole('button', { name: 'Link anfordern' }).click()
  await expect(page.getByRole('heading', { name: 'Schau in dein Postfach' })).toBeVisible()
  await check(page, 'mail-sent')
  await visit('/verify#token=x', 'verify')
  await visit('/reset#token=x', 'reset')
  await visit(`/invite/${code}`, 'invite-guest')
  await visit('/invite/erfunden', 'invite-invalid')
  await visit('/verify', 'link-invalid')
})

test('Seiten mit Anmeldung', async ({ page, context, newPerson }) => {
  test.slow()
  const visit = async (path: string, name: string, heading: string) => {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    await check(page, name)
  }
  await signUp(context, 'Anna')
  await visit('/', 'welcome', 'Hallo Anna')
  await visit('/households/new', 'create', 'WG erstellen')
  const { id } = await createHousehold(context, 'WG Sonnenweg')
  const { code } = await createInvite(context, id)
  await visit(`/h/${id}`, 'home-alone', 'WG Sonnenweg')

  for (const name of ['Ben', 'Chiara Bernasconi-Zürcher', 'Dario', 'Elif']) {
    const person = await newPerson()
    await signUp(person.context(), name)
    if (name === 'Ben') {
      await person.goto(`/invite/${code}`)
      await expect(person.getByRole('button', { name: 'Beitreten' })).toBeVisible()
      await check(person, 'invite-member')
    }
    await api(person.context(), 'POST', `/invites/${code}/accept`)
    if (name === 'Ben') {
      await person.goto(`/h/${id}/household`)
      await expect(person.getByRole('heading', { name: 'Einstellungen' })).toBeVisible()
      await check(person, 'household-member')
    }
  }
  await db(
    `update memberships set joined_on = '2026-01-01', left_on = '2026-06-30'
     where household_id = $1 and user_id = (select id from users where name = 'Dario' and email like 'dario-%'
       and id in (select user_id from memberships where household_id = $1))`,
    [id],
  )
  await visit(`/h/${id}`, 'home', 'WG Sonnenweg')
  await visit(`/h/${id}/money`, 'money', 'Geld')
  await visit(`/h/${id}/household`, 'household', 'Mitglieder')
  await page.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await check(page, 'household-edit')
  await createHousehold(context, 'Ferienhaus Engadin')
  await visit('/households', 'households', 'Deine WGs')
  await visit('/account', 'account', 'Dein Konto')
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Datenschutz' })).toBeVisible()
  await visit('/gibt-es-nicht', 'not-found', 'Hier wohnt niemand')
  await page.goto(`/h/${id}`)
  await expect(page.getByText('Elif')).toBeVisible()
  await page.route('**/api/**', (route) => route.abort())
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
  await expect(page.getByRole('alert')).toContainText('Du siehst den letzten bekannten Stand.', { timeout: 10_000 })
  await expect(page.getByText('Elif')).toBeVisible()
  await check(page, 'outdated')
  await page.unroute('**/api/**')
  await page.route('**/api/v1/households', (route) => route.abort())
  await page.goto('/')
  await expect(page.getByRole('alert')).toBeVisible()
  await check(page, 'offline')
})
