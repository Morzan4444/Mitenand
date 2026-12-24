import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { RUN_DIR } from '../support/run.ts'
import { api, createHousehold, createInvite, db, expect, signUp, test } from '../support/test.ts'

/** Checks accessibility in light and dark, and leaves pictures in the directory of the run to look at. */
async function check(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await expect(page.getByText('Einen Moment …')).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready)
    const { violations } = await new AxeBuilder({ page }).analyze()
    expect.soft(violations.map(({ id, nodes }) => [id, nodes.map((n) => n.html)]), `${name} ${colorScheme}`).toEqual([])
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect.soft(overflow, `${name} is wider than the window`).toBeLessThanOrEqual(0)
    const file = `${name}-${test.info().project.name}-${colorScheme}.png`
    await page.screenshot({ path: join(RUN_DIR, 'screens', file), fullPage: true })
  }
}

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
