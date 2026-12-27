import { randomUUID } from 'node:crypto'
import type { BrowserContext, Page } from '@playwright/test'
import { day, flat } from '../support/money.ts'
import { api, createHousehold, db, expect, signUp, test } from '../support/test.ts'

const openTasks = (page: Page) => page.getByRole('list', { name: 'Offen' }).getByRole('listitem')
const dueTasks = (page: Page) => page.getByRole('list', { name: 'Fällige Aufgaben' }).getByRole('listitem')
const doneTasks = (page: Page) => page.getByRole('list', { name: 'Erledigt' }).getByRole('listitem')
const box = (page: Page, title: string) => page.getByRole('checkbox', { name: title, exact: true })
const save = (page: Page) => page.getByRole('button', { name: 'Speichern' })
const title = (page: Page) => page.getByLabel('Was ist zu tun?')

async function openList(page: Page, hid: string) {
  await page.goto(`/h/${hid}/lists`)
  await page.getByRole('link', { name: 'Aufgaben', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Aufgaben', level: 1 })).toBeVisible()
}
async function startNew(page: Page) {
  await page.getByRole('link', { name: 'Neue Aufgabe' }).click()
  await expect(page.getByRole('heading', { name: 'Neue Aufgabe' })).toBeVisible()
}
async function edit(page: Page, name: string) {
  await page.getByRole('link', { name: `${name} bearbeiten` }).click()
  await expect(page.getByRole('heading', { name: 'Aufgabe bearbeiten' })).toBeVisible()
}
async function addTask(context: BrowserContext, hid: string, content: object, done = false) {
  const id = randomUUID()
  await api(context, 'POST', `/households/${hid}/tasks`, { id, ...content })
  if (done) await api(context, 'PUT', `/households/${hid}/tasks/${id}/done`, { done })
  return id
}
const stored = async (context: BrowserContext, hid: string) =>
  (await api<{ tasks: { id: string; title: string }[] }>(context, 'GET', `/households/${hid}/tasks`)).tasks
async function alone(page: Page) {
  await signUp(page.context(), 'Anna')
  return (await createHousehold(page.context(), 'WG Sonnenweg')).id
}

test('Aufgabe erfassen, Ben zuteilen, Ben erledigt sie auf der Startseite, Anna sieht es ohne Neuladen', async ({ page, newPerson }) => {
  const { hid, ben } = await flat(page, newPerson)
  await ben.page.goto(`/h/${hid}`)
  await expect(ben.page.getByRole('heading', { name: 'Wer hier wohnt' })).toBeAttached()
  await openList(page, hid)
  await expect(page.getByText('Nichts zu tun')).toBeVisible()
  await startNew(page)
  await title(page).fill('Altglas wegbringen')
  await page.getByLabel('Notiz').fill('Container beim Bahnhof\nnur bis 20 Uhr')
  await page.getByRole('radio', { name: 'Ben' }).check()
  await page.getByLabel('Bis wann?').fill(day(1))
  await save(page).click()
  await expect(openTasks(page)).toHaveCount(1)
  await expect(openTasks(page)).toContainText('Ben')
  await expect(openTasks(page)).toContainText('morgen')
  await page.getByText('Notiz', { exact: true }).click()
  await expect(page.getByText('nur bis 20 Uhr')).toBeVisible()

  await expect(dueTasks(ben.page)).toContainText('morgen')
  await box(ben.page, 'Altglas wegbringen').click()
  await expect(dueTasks(ben.page)).toHaveCount(0)
  await expect(page.getByText('Nichts zu tun')).toBeVisible()
  await page.getByText('Erledigt', { exact: true }).click()
  await expect(doneTasks(page)).toContainText('Ben')

  // Also while the section is open.
  await ben.page.goto(`/h/${hid}/lists/tasks`)
  await ben.page.getByText('Erledigt', { exact: true }).click()
  await box(ben.page, 'Altglas wegbringen').click()
  await expect(doneTasks(page)).toHaveCount(0)
  await expect(openTasks(page)).toHaveCount(1)
})

test('eine aufgeklappte Notiz bleibt offen und aktuell; ohne Verbindung sagt sie es', async ({ page, newPerson }) => {
  const { hid, ben } = await flat(page, newPerson)
  const id = await addTask(page.context(), hid, { title: 'Fenster', note: 'Küche' })
  await addTask(page.context(), hid, { title: 'Abfall' })
  let lists = 0
  page.on('response', async (response) => {
    if (!response.url().endsWith('/tasks') || !response.ok()) return
    lists++
    expect(await response.text()).not.toContain('Küche')
  })
  await openList(page, hid)
  await expect(openTasks(page)).toHaveCount(2)
  expect(lists).toBeGreaterThan(0)
  const note = page.getByText('Notiz', { exact: true })
  await expect(note).toHaveCount(1)
  await page.route(`**/tasks/${id}`, (route) => route.abort())
  await note.click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung', { timeout: 15_000 })
  await page.unroute(`**/tasks/${id}`)
  await page.getByRole('button', { name: 'Nochmals versuchen' }).click()
  await expect(page.getByText('Küche', { exact: true })).toBeVisible()

  await api(ben.context, 'PUT', `/households/${hid}/tasks/${id}`, { version: 1, title: 'Alle Fenster', note: 'Küche und Bad', assigneeId: null, dueOn: null })
  await expect(page.getByText('Küche und Bad')).toBeVisible()
  await expect(openTasks(page).filter({ hasText: 'Alle Fenster' })).toBeVisible()
})

test('mehr als 200 offene Aufgaben gehen nicht, und das Getippte bleibt stehen', async ({ page }) => {
  const hid = await alone(page)
  await db(
    `insert into tasks (id, household_id, title, note, created_by, created_at)
     select gen_random_uuid(), $1, 'Aufgabe ' || i, '', m.id, now() from memberships m, generate_series(1, 200) i where m.household_id = $1`,
    [hid],
  )
  await openList(page, hid)
  await startNew(page)
  await title(page).fill('Fenster')
  await save(page).click()
  await expect(page.getByRole('alert')).toContainText('200')
  await expect(title(page)).toHaveValue('Fenster')
})

test('gleichzeitig bearbeitet: nichts geht verloren', async ({ page, newPerson }) => {
  const { hid, ben } = await flat(page, newPerson)
  const id = await addTask(page.context(), hid, { title: 'Fenster', note: 'Küche' })
  await openList(page, hid)
  await edit(page, 'Fenster')
  await title(page).fill('Fenster putzen')
  await ben.page.goto(`/h/${hid}/lists/tasks`)
  await edit(ben.page, 'Fenster')
  await ben.page.getByLabel('Notiz').fill('Küche und Bad')
  await title(ben.page).fill('Alle Fenster')
  await save(ben.page).click()
  await expect(openTasks(ben.page)).toContainText('Alle Fenster')

  await save(page).click()
  await expect(page.getByRole('alert')).toContainText('Jemand hat die Aufgabe inzwischen geändert')
  const theirs = page.getByRole('region', { name: 'Neue Fassung' })
  await expect(theirs).toContainText('Alle Fenster')
  await expect(theirs).toContainText('Küche und Bad')
  await expect(title(page)).toHaveValue('Fenster putzen')
  await expect(page.getByLabel('Notiz')).toHaveValue('Küche und Bad')
  await save(page).click()
  await expect(openTasks(page)).toContainText('Fenster putzen')
  expect(await stored(page.context(), hid)).toMatchObject([{ title: 'Fenster putzen' }])
  expect(await api(page.context(), 'GET', `/households/${hid}/tasks/${id}`)).toMatchObject({ note: 'Küche und Bad' })
})

test('Doppelklick auf Speichern ergibt eine Aufgabe', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await startNew(page)
  await title(page).fill('Abfall')
  await save(page).dblclick()
  await expect(openTasks(page)).toHaveCount(1)
  expect(await stored(page.context(), hid)).toHaveLength(1)
})

test('nach Bens Auszug steht seine Aufgabe bei allen', async ({ page, newPerson }) => {
  const { hid, ben, caro, moveOut } = await flat(page, newPerson)
  await addTask(page.context(), hid, { title: 'Velo flicken', assigneeId: ben.id, dueOn: day(2) })
  await page.goto(`/h/${hid}/members/${ben.id}/exit`)
  await expect(page.getByText('1 offene Aufgabe')).toBeVisible()
  await caro.page.goto(`/h/${hid}`)
  await expect(caro.page.getByRole('heading', { name: 'Wer hier wohnt' })).toBeAttached()
  await expect(dueTasks(caro.page)).toHaveCount(0)

  await moveOut(ben)
  for (const person of [page, caro.page]) {
    await person.goto(`/h/${hid}`)
    await expect(dueTasks(person)).toContainText('Ben (ausgezogen), wer übernimmt?')
  }
  await openList(page, hid)
  await page.getByRole('radio', { name: 'Meine' }).check()
  await expect(openTasks(page)).toHaveCount(0)
  await page.getByRole('radio', { name: 'Alle' }).check()
  await edit(page, 'Velo flicken')
  await page.getByRole('radio', { name: 'Anna' }).check()
  await save(page).click()
  await page.getByRole('radio', { name: 'Meine' }).check()
  await expect(openTasks(page)).toHaveCount(1)
})

test('ohne Verbindung geht nichts Getipptes verloren, und ein Häkchen springt zurück', async ({ page }) => {
  const hid = await alone(page)
  await addTask(page.context(), hid, { title: 'Abfall' })
  await openList(page, hid)
  const lose = (route: { request: () => { method: () => string }; abort: () => Promise<void>; continue: () => Promise<void> }) =>
    route.request().method() === 'GET' ? route.continue() : route.abort()
  await page.route('**/tasks**', lose)
  await page.route('**/tasks/**', lose)
  await box(page, 'Abfall').click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  await expect(box(page, 'Abfall')).not.toBeChecked()
  await startNew(page)
  await title(page).fill('Fenster')
  await save(page).click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  await expect(title(page)).toHaveValue('Fenster')
  await page.unroute('**/tasks**')
  await page.unroute('**/tasks/**')
  await save(page).click()
  await expect(openTasks(page)).toHaveCount(2)
})

test('kam die Aufgabe an und wurde gelöscht, lädt nichts zum nochmaligen Speichern ein', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await startNew(page)
  let lost = false
  await page.route('**/tasks', async (route) => {
    if (lost || route.request().method() !== 'POST') return route.fallback()
    lost = true
    await route.fetch()
    return route.abort()
  })
  await title(page).fill('Fenster')
  await save(page).click()
  await expect(page.getByRole('alert')).toContainText('Keine Verbindung')
  const { tasks } = await api<{ tasks: { id: string }[] }>(page.context(), 'GET', `/households/${hid}/tasks`)
  await api(page.context(), 'DELETE', `/households/${hid}/tasks/${tasks[0]!.id}`)
  await save(page).click()
  await expect(page.getByRole('status').filter({ hasText: 'inzwischen hat sie jemand gelöscht' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(save(page)).toHaveCount(0)
  await page.getByRole('link', { name: 'Zu den Aufgaben' }).click()
  await expect(page.getByText('Nichts zu tun')).toBeVisible()
})

test('Erledigtes lädt erst beim Öffnen und seitenweise und lässt sich löschen', async ({ page }) => {
  const hid = await alone(page)
  for (let i = 1; i <= 51; i++) await addTask(page.context(), hid, { title: `Aufgabe ${i}` }, true)
  const loaded: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/tasks/done')) loaded.push(request.url())
  })
  await openList(page, hid)
  await expect(page.getByText('Nichts zu tun')).toBeVisible()
  expect(loaded).toEqual([])
  await page.getByText('Erledigt', { exact: true }).click()
  await expect(doneTasks(page)).toHaveCount(50)
  await page.getByRole('button', { name: 'Ältere zeigen' }).click()
  await expect(doneTasks(page)).toHaveCount(51)
  await expect(page.getByRole('button', { name: 'Ältere zeigen' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Löschen Aufgabe 51' }).click()
  await page.getByRole('button', { name: 'Wirklich löschen?' }).click()
  await expect(doneTasks(page)).toHaveCount(50)
})

test('mit der Tastatur erledigt, bleibt der Ort erhalten', async ({ page }) => {
  const hid = await alone(page)
  for (const name of ['Erste', 'Zweite']) await addTask(page.context(), hid, { title: name })
  await openList(page, hid)
  await box(page, 'Erste').focus()
  await page.keyboard.press('Space')
  await expect(box(page, 'Zweite')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.getByRole('heading', { name: 'Aufgaben', level: 1 })).toBeFocused()

  await page.getByText('Erledigt', { exact: true }).click()
  // Long enough that the browser would notice a button that cannot have the focus.
  await page.route('**/tasks/*', async (route) => {
    if (route.request().method() === 'DELETE') await new Promise((resolve) => setTimeout(resolve, 300))
    await route.continue()
  })
  await page.getByRole('button', { name: 'Löschen Zweite' }).focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(600)
  await page.keyboard.press('Enter')
  await expect(box(page, 'Erste')).toBeFocused()
  await expect(doneTasks(page)).toHaveCount(1)
})

test('kommt die Antwort erst nach dem Verlassen des Formulars, bleibt man, wo man ist', async ({ page }) => {
  const hid = await alone(page)
  await openList(page, hid)
  await startNew(page)
  await page.route('**/tasks', async (route) => {
    if (route.request().method() === 'POST') await new Promise((resolve) => setTimeout(resolve, 3000))
    await route.continue()
  })
  await title(page).fill('Fenster')
  const answered = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/tasks'))
  await save(page).click()
  await page.getByRole('link', { name: 'Geld' }).click()
  await page.getByRole('link', { name: 'Ausgabe erfassen' }).click()
  await expect(page.getByRole('heading', { name: 'Ausgabe erfassen' })).toBeVisible()
  await page.getByLabel('Wofür?').fill('Pizza')
  await answered
  await page.waitForTimeout(500)
  await expect(page).toHaveURL(`/h/${hid}/money/new`)
  await expect(page.getByLabel('Wofür?')).toHaveValue('Pizza')
  await page.goto(`/h/${hid}/lists/tasks`)
  await expect(openTasks(page)).toHaveCount(1)
})

test('erledigt jemand die Aufgabe während des Bearbeitens, sagt es die Liste nach dem Speichern', async ({ page }) => {
  const hid = await alone(page)
  const id = await addTask(page.context(), hid, { title: 'Fenster' })
  await openList(page, hid)
  await edit(page, 'Fenster')
  await title(page).fill('Fenster putzen')
  await api(page.context(), 'PUT', `/households/${hid}/tasks/${id}/done`, { done: true })
  await save(page).click()
  await expect(page.getByRole('status').filter({ hasText: 'Jemand hat die Aufgabe inzwischen erledigt' })).toBeVisible()
  await expect(page.getByText('Nichts zu tun')).toBeVisible()
})

test('ist die Aufgabe gelöscht, bietet das Formular kein Löschen mehr an', async ({ page }) => {
  const hid = await alone(page)
  const id = await addTask(page.context(), hid, { title: 'Fenster' })
  await openList(page, hid)
  await edit(page, 'Fenster')
  await expect(page.getByRole('button', { name: 'Löschen' })).toBeVisible()
  await title(page).fill('Fenster putzen')
  await api(page.context(), 'DELETE', `/households/${hid}/tasks/${id}`)
  await save(page).click()
  await expect(page.getByRole('alert')).toContainText('inzwischen jemand gelöscht')
  await expect(page.getByRole('button', { name: 'Löschen' })).toHaveCount(0)
})

test('die Startseite sagt, welche Aufgabe gerade erledigt wurde', async ({ page }) => {
  const hid = await alone(page)
  await addTask(page.context(), hid, { title: 'Abfall', dueOn: day(0) })
  await page.goto(`/h/${hid}`)
  await box(page, 'Abfall').click()
  await expect(page.getByRole('status').filter({ hasText: '«Abfall» ist erledigt.' })).toBeVisible()
  await expect(dueTasks(page)).toHaveCount(0)
})

test('ein Doppeltippen erledigt nur eine Aufgabe', async ({ page }) => {
  const hid = await alone(page)
  for (const name of ['Erste', 'Zweite', 'Dritte']) await addTask(page.context(), hid, { title: name, dueOn: day(1) })
  for (const [path, left] of [[`/h/${hid}/lists/tasks`, ['Zweite', 'Dritte']], [`/h/${hid}`, ['Dritte']]] as const) {
    await page.goto(path)
    const first = page.getByRole('checkbox').first()
    await expect(first).toBeVisible()
    const { x, y, width, height } = (await first.boundingBox())!
    await page.mouse.click(x + width / 2, y + height / 2)
    // Usually, the next one is in its place by then.
    await page.waitForTimeout(250)
    await page.mouse.click(x + width / 2, y + height / 2)
    await expect(page.getByRole('checkbox')).toHaveCount(left.length)
    await page.waitForTimeout(600)
    expect((await stored(page.context(), hid)).map(({ title }) => title)).toEqual(left)
  }
})
