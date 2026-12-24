import type { BrowserContext, Page } from '@playwright/test'
import { api, createHousehold, createInvite, db, expect, mailLink, newEmail, PASSWORD, signUp, test } from '../support/test.ts'

test('Anna gründet eine WG, und Ben kommt über ihren Einladungslink direkt hinein', async ({ page: anna, newPerson }) => {
  const annasMail = newEmail('anna')
  await anna.goto('/')
  await anna.getByRole('link', { name: 'Konto erstellen' }).click()
  await anna.getByLabel('Name').fill('Anna')
  await anna.getByLabel('E-Mail').fill(annasMail)
  await anna.getByLabel('Passwort').fill(PASSWORD)
  await anna.getByRole('button', { name: 'Konto erstellen' }).click()
  await expect(anna.getByRole('heading', { name: 'Schau in dein Postfach' })).toBeVisible()
  await expect(anna.getByText(annasMail)).toBeVisible()

  await anna.goto(await mailLink(annasMail))
  await expect(anna).toHaveURL('/verify')
  await anna.getByLabel('Passwort').fill(PASSWORD)
  await anna.getByRole('button', { name: 'Bestätigen' }).click()

  await anna.getByRole('link', { name: 'WG erstellen' }).click()
  await anna.getByLabel('Name der WG').fill('WG Sonnenweg')
  await anna.getByRole('button', { name: 'WG erstellen' }).click()
  await expect(anna.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()

  await anna.getByRole('navigation').getByRole('link', { name: 'WG', exact: true }).click()
  await anna.getByRole('button', { name: 'Einladungslink erstellen' }).click()
  await anna.getByRole('button', { name: 'Link kopieren' }).click()
  await expect(anna.getByText('Link kopiert')).toBeVisible()
  const inviteLink = await anna.evaluate(() => navigator.clipboard.readText())
  expect(inviteLink).toContain('/invite/')

  const ben = await newPerson()
  const bensMail = newEmail('ben')
  await ben.goto(inviteLink)
  await expect(ben.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
  await ben.getByRole('link', { name: 'Konto erstellen' }).click()
  await ben.getByLabel('Name').fill('Ben')
  await ben.getByLabel('E-Mail').fill(bensMail)
  await ben.getByLabel('Passwort').fill(PASSWORD)
  await ben.getByRole('button', { name: 'Konto erstellen' }).click()
  await expect(ben.getByRole('heading', { name: 'Schau in dein Postfach' })).toBeVisible()

  await ben.goto(await mailLink(bensMail))
  await ben.getByLabel('Passwort').fill(PASSWORD)
  await ben.getByRole('button', { name: 'Bestätigen' }).click()
  await expect(ben.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
  await expect(ben).toHaveURL(/\/h\/[\w-]+$/)
  await ben.getByRole('navigation').getByRole('link', { name: 'WG', exact: true }).click()
  const members = ben.getByRole('list', { name: 'Mitglieder' })
  await expect(members.getByRole('listitem')).toHaveCount(2)
  await expect(members).toContainText('Anna')
})

/** Anna with a household and an invite, all made through the API. */
async function annasHousehold(context: BrowserContext) {
  await signUp(context, 'Anna')
  const { id } = await createHousehold(context, 'WG Sonnenweg')
  return { id, invite: await createInvite(context, id) }
}

const joinAs = async (page: Page, name: string, code: string) => {
  const person = await signUp(page.context(), name)
  await api(page.context(), 'POST', `/invites/${code}/accept`)
  return person
}

test('wer angemeldet ist, sieht den Namen der WG und bestätigt den Beitritt', async ({ page, newPerson }) => {
  const { id, invite } = await annasHousehold(page.context())
  const ben = await newPerson()
  await signUp(ben.context(), 'Ben')
  await ben.goto(`/invite/${invite.code}`)
  await expect(ben.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
  await ben.getByRole('button', { name: 'Beitreten' }).click()
  await expect(ben).toHaveURL(`/h/${id}`)
  await expect(ben.getByRole('region', { name: 'Wer hier wohnt' })).toContainText('Ben')

  await ben.goto(`/invite/${invite.code}`)
  await ben.getByRole('button', { name: 'Beitreten' }).click()
  await expect(ben.getByRole('alert')).toContainText('Du bist schon in dieser WG.')
  await ben.getByRole('link', { name: 'Zur Startseite' }).click()
  await expect(ben).toHaveURL(`/h/${id}`)
})

test('mit bestehendem Konto führt die Anmeldung zurück zur Einladung', async ({ page, newPerson }) => {
  const { invite } = await annasHousehold(page.context())
  const ben = await newPerson()
  const { email } = await signUp(ben.context(), 'Ben')
  await ben.context().clearCookies()
  await ben.goto(`/invite/${invite.code}`)
  await ben.getByRole('link', { name: 'Ich habe schon ein Konto' }).click()
  await ben.getByLabel('E-Mail').fill(email)
  await ben.getByLabel('Passwort').fill(PASSWORD)
  await ben.getByRole('button', { name: 'Anmelden' }).click()
  await expect(ben.getByRole('button', { name: 'Beitreten' })).toBeVisible()
})

test('abgelaufene, zurückgezogene und erfundene Einladungen', async ({ page, newPerson }) => {
  const { id, invite } = await annasHousehold(page.context())
  const revoked = await createInvite(page.context(), id)
  await api(page.context(), 'DELETE', `/households/${id}/invites/${revoked.id}`)
  await db(`update invites set expires_at = now() - interval '1 minute' where id = $1`, [invite.id])
  const ben = await newPerson()
  for (const code of [invite.code, revoked.code, 'erfunden']) {
    await ben.goto(`/invite/${code}`)
    await expect(ben.getByRole('heading', { name: 'Diese Einladung gilt nicht mehr' })).toBeVisible()
  }
})

test('läuft die Einladung vor der Bestätigung ab, ist das Konto trotzdem bestätigt', async ({ page, newPerson }) => {
  const { invite } = await annasHousehold(page.context())
  const ben = await newPerson()
  const email = newEmail('ben')
  const registration = { email, name: 'Ben', password: PASSWORD, inviteCode: invite.code }
  await api(ben.context(), 'POST', '/auth/register', registration)
  await db(`update invites set expires_at = now() - interval '1 minute' where id = $1`, [invite.id])
  await ben.goto(await mailLink(email))
  await ben.getByLabel('Passwort').fill(PASSWORD)
  await ben.getByRole('button', { name: 'Bestätigen' }).click()
  await expect(ben.getByText('Deine E-Mail-Adresse ist bestätigt.')).toBeVisible()
  await expect(ben.getByRole('heading', { name: 'Diese Einladung gilt nicht mehr' })).toBeVisible()
  await ben.getByRole('link', { name: 'Zur Startseite' }).click()
  await expect(ben.getByRole('heading', { name: 'Hallo Ben' })).toBeVisible()
})

test('Mitglieder ohne Adminrolle sehen alles, ändern aber nichts', async ({ page, newPerson }) => {
  const { id, invite } = await annasHousehold(page.context())
  const ben = await newPerson()
  await joinAs(ben, 'Ben', invite.code)
  await ben.goto(`/h/${id}/household`)
  await expect(ben.getByRole('list', { name: 'Mitglieder' })).toContainText('Anna')
  await expect(ben.getByText('Ändern können das nur Admins.')).toBeVisible()
  await expect(ben.getByRole('heading', { name: 'Einladungen' })).toBeHidden()
  await expect(ben.getByRole('main').getByRole('button')).toHaveCount(0)
})

test('wer die Adminrolle inzwischen verloren hat, erfährt den Grund', async ({ page, newPerson }) => {
  const { id, invite } = await annasHousehold(page.context())
  const ben = await newPerson()
  await joinAs(ben, 'Ben', invite.code)
  await page.goto(`/h/${id}/household`)
  // The button is there earlier than the list, whose request would be refused as well.
  await expect(page.getByRole('list', { name: 'Einladungen' })).toBeVisible()
  await db(`update memberships set role = 'member' where household_id = $1`, [id])
  await page.getByRole('button', { name: 'Einladungslink erstellen' }).click()
  await expect(page.getByRole('alert')).toContainText('Das dürfen nur Admins.')
})

test('Rollen ändern: Es bleibt immer jemand Admin', async ({ page, newPerson }) => {
  const { id, invite } = await annasHousehold(page.context())
  await joinAs(await newPerson(), 'Ben', invite.code)
  await page.goto(`/h/${id}/household`)
  const members = page.getByRole('list', { name: 'Mitglieder' })

  await members.getByRole('button', { name: 'Anna bearbeiten' }).click()
  await members.getByLabel('Rolle').selectOption('Mitglied')
  await members.getByRole('button', { name: 'Speichern' }).click()
  await expect(members.getByRole('alert')).toContainText('mindestens eine Admin-Person')
  await members.getByRole('button', { name: 'Abbrechen' }).click()
  await expect(members.getByRole('button', { name: 'Anna bearbeiten' })).toBeFocused()

  await members.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await members.getByLabel('Rolle').selectOption('Admin')
  await members.getByLabel('Eingezogen am').fill('2026-03-01')
  await members.getByRole('button', { name: 'Speichern' }).click()
  await expect(members.getByRole('listitem').filter({ hasText: 'Ben' })).toContainText('Admin · Seit 1. März 2026')
})

test('Einladung teilen und zurückziehen', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.share = async (data) => {
      document.title = `geteilt: ${data?.url}`
    }
  })
  const { id, invite } = await annasHousehold(page.context())
  await page.goto(`/h/${id}/household`)
  await page.getByRole('button', { name: 'Teilen' }).click()
  await expect(page).toHaveTitle(new RegExp(`^geteilt: http.*/invite/${invite.code}$`))
  await page.getByRole('button', { name: 'Zurückziehen' }).click()
  await page.getByRole('button', { name: 'Wirklich zurückziehen?' }).click()
  await expect(page.getByRole('list', { name: 'Einladungen' })).toBeHidden()
})

test('ohne Zugriff auf die Zwischenablage bleibt der Link markiert', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  const { id, invite } = await annasHousehold(page.context())
  await page.goto(`/h/${id}/household`)
  await page.getByRole('button', { name: 'Link kopieren' }).click()
  await expect(page.getByText('Der Link ist markiert')).toBeVisible()
  expect(await page.evaluate(() => getSelection()?.toString())).toContain(`/invite/${invite.code}`)
})

test('Einstellungen ändern und zwischen WGs wechseln', async ({ page }) => {
  const { id } = await annasHousehold(page.context())
  await page.goto(`/h/${id}/household`)
  await page.getByLabel('Name der WG').fill('WG Mondweg')
  await page.getByLabel('Währung').selectOption('EUR')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Gespeichert')).toBeVisible()

  await page.getByRole('link', { name: 'WG Mondweg WG wechseln' }).click()
  await page.getByRole('link', { name: 'WG erstellen' }).click()
  await page.getByLabel('Name der WG').fill('WG Bachstrasse')
  await page.getByRole('button', { name: 'WG erstellen' }).click()
  await expect(page.getByRole('heading', { name: 'WG Bachstrasse' })).toBeVisible()
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'WG Bachstrasse' })).toBeVisible()
  await page.getByRole('link', { name: 'WG Bachstrasse WG wechseln' }).click()
  await page.getByRole('link', { name: 'WG Mondweg' }).click()
  await expect(page).toHaveURL(`/h/${id}`)
})

test('eine fremde WG sieht aus, als gäbe es sie nicht', async ({ page, newPerson }) => {
  const { id } = await annasHousehold(page.context())
  const ben = await newPerson()
  await signUp(ben.context(), 'Ben')
  await ben.goto(`/h/${id}/household`)
  await expect(ben.getByRole('heading', { name: 'Hier wohnt niemand' })).toBeVisible()
})

test('gespeichert wird nur, was geändert wurde', async ({ page, newPerson }) => {
  const { id, invite } = await annasHousehold(page.context())
  await joinAs(await newPerson(), 'Ben', invite.code)
  await page.goto(`/h/${id}/household`)
  const bodies: unknown[] = []
  page.on('request', (request) => {
    if (request.method() === 'PATCH') bodies.push(request.postDataJSON())
  })
  await page.getByLabel('Name der WG').fill('WG Mondweg')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Gespeichert')).toBeVisible()
  await page.getByLabel('Währung').selectOption('EUR')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Gespeichert')).toBeVisible()

  const members = page.getByRole('list', { name: 'Mitglieder' })
  await members.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await members.getByRole('button', { name: 'Speichern' }).click()
  await expect(members.getByLabel('Rolle')).toBeHidden()
  await members.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await members.getByLabel('Rolle').selectOption('Admin')
  await members.getByRole('button', { name: 'Speichern' }).click()
  await expect(members.getByLabel('Rolle')).toBeHidden()
  expect(bodies).toEqual([{ name: 'WG Mondweg' }, { currency: 'EUR' }, { role: 'admin' }])
})
