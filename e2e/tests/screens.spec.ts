import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserContext, Route } from '@playwright/test'
import { day, flat } from '../support/money.ts'
import { RUN_DIR } from '../support/run.ts'
import { check } from '../support/screens.ts'
import { api, createHousehold, createInvite, db, expect, signUp, test } from '../support/test.ts'

test('Seiten ohne Anmeldung', async ({ page, newPerson }) => {
  test.slow()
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
  // On a device that knows nothing yet; otherwise the shopping list would open.
  await page.evaluate(() => localStorage.clear())
  await page.goto('/')
  await expect(page.getByRole('alert')).toBeVisible()
  await check(page, 'offline')
})

test('Einkaufsliste', async ({ page, context }) => {
  test.slow()
  await signUp(context, 'Anna')
  const { id: hid } = await createHousehold(context, 'WG Sonnenweg')
  await page.goto(`/h/${hid}/lists/shopping`)
  await expect(page.getByText('Alles da')).toBeVisible()
  await check(page, 'shopping-empty')
  await page.getByRole('button', { name: 'Hinzufügen' }).click()
  await expect(page.getByText('Bitte ausfüllen.')).toBeVisible()
  await check(page, 'shopping-invalid')

  await putOnList(context, hid, [
    ['Milch', '2 l'],
    ['Brot'],
    ['Tomaten geschält, aus der Dose, die ohne Zucker und nicht die ganz billigen vom letzten Mal, bitte', '4 Dosen zu je 400 g'],
    ['Donaudampfschifffahrtsgesellschaftskapitänsmützenreinigungsmittelnachfüllpackung', '1'],
  ])
  await putOnList(context, hid, [['WC-Papier', '1 Packung'], ['Eier', '10'], ['Abwaschmittel']], true)
  await page.reload()
  await expect(page.getByRole('checkbox')).toHaveCount(7)
  await check(page, 'shopping')
  await page.setViewportSize({ ...page.viewportSize()!, width: 320 })
  await check(page, 'shopping-320')
  await page.setViewportSize({ ...page.viewportSize()!, width: test.info().project.name === 'phone' ? 390 : 1280 })
  await page.getByRole('button', { name: 'Brot bearbeiten' }).click()
  await check(page, 'shopping-edit')
  await page.getByRole('button', { name: 'Abbrechen' }).click()
  await page.route('**/shopping/*', (route) => refuse(route, 400, 'VALIDATION_ERROR'))
  await page.getByRole('checkbox', { name: 'Brot' }).click()
  await expect(page.getByRole('alert')).toContainText('Brot')
  await check(page, 'shopping-failed')
  await page.route('**/shopping', (route) => (route.request().method() === 'POST' ? refuse(route, 409, 'LIST_FULL') : route.continue()))
  for (const name of ['Olivenöl', 'Gemüse für die Lasagne am Samstag', 'Kaffee']) {
    await page.getByLabel('Was fehlt?').fill(name)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toContainText(name)
  }
  await check(page, 'shopping-not-added')
  await page.unroute('**/shopping')
  await page.getByRole('button', { name: 'Nochmals versuchen' }).click()
  await expect(page.getByRole('checkbox')).toHaveCount(10)
  await page.getByLabel('Was fehlt?').fill('Salz')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Salz hinzugefügt')).toBeVisible()
  await page.getByRole('button', { name: 'Salz bearbeiten' }).click()
  await expect
    .poll(() => db('select from shopping_items where household_id = $1 and name = $2', [hid, 'Salz']))
    .toHaveLength(1)
  const { items } = await api<{ items: { id: string; name: string }[] }>(context, 'GET', `/households/${hid}/shopping`)
  const added = items.filter(({ name }) => ['Olivenöl', 'Gemüse für die Lasagne am Samstag', 'Kaffee', 'Salz'].includes(name))
  await api(context, 'POST', `/households/${hid}/shopping/remove`, { ids: added.map(({ id }) => id) })
  await expect(page.getByText('«Salz» steht nicht mehr auf der Liste.')).toBeVisible()
  await check(page, 'shopping-vanished')
  await page.goto(`/h/${hid}`)
  await expect(page.getByText('4 Einträge offen')).toBeVisible()
  await check(page, 'home-shopping')
  await page.goto(`/h/${hid}/lists/shopping`)
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await expect(page.getByLabel('Danach von der Einkaufsliste nehmen')).toBeVisible()
  await check(page, 'shopping-expense')

  await putOnList(context, hid, Array.from({ length: 53 }, (_, i) => [`Vorrat ${i + 1}`, `${i + 1} Stück`]))
  await page.goto(`/h/${hid}/lists/shopping`)
  await expect(page.getByRole('checkbox')).toHaveCount(60)
  await check(page, 'shopping-60')
  await page.route('**/shopping/*', (route) => refuse(route, 400, 'VALIDATION_ERROR'))
  await page.getByRole('checkbox', { name: 'Vorrat 40' }).click()
  await expect(page.getByRole('alert')).toContainText('Vorrat 40')
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
  // Only what is in view.
  const file = `shopping-far-down-${test.info().project.name}.png`
  await page.screenshot({ path: join(RUN_DIR, 'screens', file) })
})

test('Einkaufsliste ohne Verbindung', async ({ page, context }) => {
  await signUp(context, 'Anna')
  const { id: hid } = await createHousehold(context, 'WG Sonnenweg')
  await putOnList(context, hid, [['Milch', '2 l'], ['Brot'], ['Rüebli', '1 kg']])
  await putOnList(context, hid, [['Eier', '10']], true)
  await page.goto(`/h/${hid}/lists/shopping`)
  await expect(page.getByRole('checkbox')).toHaveCount(4)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect(page.getByRole('checkbox')).toHaveCount(4)
  await context.setOffline(true)
  await page.goto('/')
  await expect(page.getByText('Ohne Verbindung')).toBeVisible()
  await check(page, 'shopping-offline')
  await page.getByRole('checkbox', { name: 'Milch' }).click()
  await page.getByLabel('Was fehlt?').fill('Tee')
  await page.keyboard.press('Enter')
  await expect(page.getByText('2 Änderungen warten auf Verbindung')).toBeVisible()
  await check(page, 'shopping-waiting')
  await page.getByRole('link', { name: 'Geld' }).click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  await check(page, 'money-offline')
  await page.route('**/shopping', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()))
  await page.route('**/shopping/*', (route) => route.abort())
  await context.setOffline(false)
  await expect(page.getByRole('heading', { name: 'Geld', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Dein Konto' }).click()
  await page.getByRole('button', { name: 'Abmelden' }).click()
  await expect(page.getByRole('button', { name: 'Trotzdem abmelden' })).toBeVisible()
  await check(page, 'logout-unsaved')
})

const refuse = (route: Route, status: number, code: string) =>
  route.fulfill({ status, json: { error: { code, message: 'x' } } })

async function putOnList(context: BrowserContext, hid: string, items: string[][], checked = false) {
  for (const [name, quantity = ''] of items) {
    const id = randomUUID()
    await api(context, 'POST', `/households/${hid}/shopping`, { id, name, quantity })
    if (checked) await api(context, 'PATCH', `/households/${hid}/shopping/${id}`, { checked: true })
  }
}

test('Aufgaben', async ({ page, newPerson }) => {
  test.slow()
  const { hid, url, anna, ben, caro, moveOut } = await flat(page, newPerson)
  const context = page.context()
  const add = async (content: object, done = false) => {
    const id = randomUUID()
    await api(context, 'POST', `/households/${hid}/tasks`, { id, ...content })
    if (done) await api(context, 'PUT', `/households/${hid}/tasks/${id}/done`, { done })
    return id
  }
  await page.goto(url('/lists/tasks'))
  await expect(page.getByText('Nichts zu tun')).toBeVisible()
  await check(page, 'tasks-empty')
  await page.getByRole('link', { name: 'Neue Aufgabe' }).click()
  await expect(page.getByRole('heading', { name: 'Neue Aufgabe' })).toBeVisible()
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Bitte ausfüllen.')).toBeVisible()
  await check(page, 'task-new-invalid')

  const long = 'Den Keller aufräumen, das alte Sofa zum Entsorgungshof bringen und nachfragen, ob jemand die Velos noch braucht'
  const glass = await add({ title: 'Altglas wegbringen', assigneeId: anna.id, dueOn: day(-3) })
  await add({ title: 'Velo flicken', assigneeId: caro.id, dueOn: day(1), note: 'Flickzeug liegt im Keller' })
  await add({ title: long, assigneeId: ben.id, dueOn: day(0), note: `${long}.\n\n${'Donaudampfschifffahrtsgesellschaftskapitänsmütze'.repeat(4)}\n\n- Sofa\n- Velos\n- Farbe` })
  await add({ title: 'Glühbirne im Bad ersetzen' })
  await add({ title: 'Kühlschrank abtauen', dueOn: day(5) })
  await add({ title: 'Abfall', assigneeId: ben.id }, true)
  await add({ title: long, note: 'Mit dem Auto von Bens Eltern' }, true)
  await page.goto(url(`/members/${caro.id}/exit`))
  await expect(page.getByText('1 offene Aufgabe')).toBeVisible()
  await check(page, 'exit-tasks')
  await moveOut(caro)
  await page.goto(url('/lists/tasks'))
  await page.getByText('Notiz', { exact: true }).nth(0).click()
  await page.getByText('Notiz', { exact: true }).nth(1).click()
  await page.getByText('Erledigt', { exact: true }).click()
  await expect(page.getByRole('checkbox')).toHaveCount(7)
  await expect(page.getByText('Flickzeug liegt im Keller')).toBeVisible()
  await check(page, 'tasks')
  await page.setViewportSize({ ...page.viewportSize()!, width: 320 })
  await page.getByRole('button', { name: 'Löschen Abfall' }).click()
  await check(page, 'tasks-320')
  await page.setViewportSize({ ...page.viewportSize()!, width: test.info().project.name === 'phone' ? 390 : 1280 })
  await page.route('**/tasks/*/done', (route) => route.abort())
  await page.getByRole('checkbox', { name: 'Altglas wegbringen' }).click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  await check(page, 'tasks-failed')

  await page.getByRole('link', { name: 'Altglas wegbringen bearbeiten' }).click()
  await expect(page.getByRole('heading', { name: 'Aufgabe bearbeiten' })).toBeVisible()
  await check(page, 'task-edit')
  await page.getByLabel('Was ist zu tun?').fill('Altglas und Büchsen wegbringen')
  await api(ben.context, 'PUT', `/households/${hid}/tasks/${glass}`, {
    version: 1,
    title: 'Altglas zum Bahnhof bringen',
    note: 'Bis 20 Uhr',
    assigneeId: ben.id,
    dueOn: day(0),
  })
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('heading', { name: 'Neue Fassung' })).toBeVisible()
  await check(page, 'task-conflict')
  await api(context, 'DELETE', `/households/${hid}/tasks/${glass}`)
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('alert')).toContainText('inzwischen jemand gelöscht')
  await check(page, 'task-deleted')
  await page.goto(url(`/lists/tasks/${glass}`))
  await expect(page.getByText('Diese Aufgabe ist erledigt oder gelöscht.')).toBeVisible()
  await check(page, 'task-not-open')

  for (let i = 1; i <= 40; i++) await add({ title: `Aufgabe ${i}`, assigneeId: i % 3 ? null : ben.id, dueOn: day(i - 6) })
  await page.goto(url())
  await expect(page.getByRole('list', { name: 'Fällige Aufgaben' }).getByRole('listitem')).toHaveCount(5)
  await check(page, 'home-tasks')
  await page.goto(url('/lists/tasks'))
  await expect(page.getByRole('checkbox')).toHaveCount(44)
  await check(page, 'tasks-many')

  await page.getByRole('link', { name: 'Kühlschrank abtauen bearbeiten' }).click()
  await expect(page.getByRole('heading', { name: 'Aufgabe bearbeiten' })).toBeVisible()
  await page.getByLabel('Was ist zu tun?').fill('Kühlschrank abtauen und putzen')
  const { tasks } = await api<{ tasks: { id: string; title: string }[] }>(context, 'GET', `/households/${hid}/tasks`)
  const fridge = tasks.find(({ title }) => title === 'Kühlschrank abtauen')!
  await api(context, 'PUT', `/households/${hid}/tasks/${fridge.id}/done`, { done: true })
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Jemand hat die Aufgabe inzwischen erledigt')).toBeVisible()
  await check(page, 'task-saved-done')
  await page.unroute('**/tasks/*/done')
  await page.goto(url())
  await page.getByRole('checkbox', { name: 'Aufgabe 1', exact: true }).click()
  await expect(page.getByText('«Aufgabe 1» ist erledigt.')).toBeVisible()
  await check(page, 'home-task-finished')

  await db(
    `insert into tasks (id, household_id, title, note, created_by, created_at)
     select gen_random_uuid(), $1, 'Aufgabe ' || i, '', $2, now() from generate_series(1, 200) i`,
    [hid, anna.id],
  )
  await page.goto(url('/lists/tasks/new'))
  await page.getByLabel('Was ist zu tun?').fill('Noch eine')
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByRole('alert')).toContainText('200')
  await check(page, 'task-too-many')
})
