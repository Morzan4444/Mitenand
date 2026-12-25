import { randomUUID } from 'node:crypto'
import { day, flat } from '../support/money.ts'
import { check } from '../support/screens.ts'
import { api, createInvite, db, expect, test } from '../support/test.ts'

test.slow()

test('ein Auszug durch eine Admin-Person beendet alte Links und bietet einen neuen an', async ({ page, newPerson }) => {
  const { hid, url, ben, caro } = await flat(page, newPerson)
  const old = await createInvite(page.context(), hid)
  await page.goto(url(`/members/${caro.id}/exit`))
  await page.getByLabel('Letzter Tag in der WG').fill(day(-1))
  await page.getByRole('button', { name: 'Speichern' }).click()
  const notice = page.getByRole('status').filter({ hasText: 'Alle bisherigen Einladungslinks gelten nicht mehr' })
  await expect(notice).toBeVisible()
  await check(page, 'settlement-links-revoked')
  await caro.page.goto(`/invite/${old.code}`)
  await expect(caro.page.getByText('Diese Einladung gilt nicht mehr')).toBeVisible()

  await page.goto(url(`/members/${ben.id}/exit`))
  await page.getByLabel('Letzter Tag in der WG').fill(day(3))
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(notice).toBeVisible()
  await expect(page.getByLabel('Einladungslink')).toHaveCount(0)
  await check(page, 'household-links-revoked')
  await notice.getByRole('link', { name: 'Neue Einladung' }).click()
  await expect(page.getByRole('heading', { name: 'Einladungen' })).toBeInViewport()
  await page.getByRole('button', { name: 'Einladungslink erstellen' }).click()
  const link = await page.getByLabel('Einladungslink').inputValue()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Mitglieder' })).toBeVisible()
  await expect(notice).toBeHidden()

  // As if it had been made while Caro still lived there.
  await db(`update invites set created_at = created_at - interval '2 days' where household_id = $1 and revoked_at is null`, [hid])
  await caro.page.goto(link)
  await caro.page.getByRole('button', { name: 'Beitreten' }).click()
  await expect(caro.page.getByRole('alert')).toContainText('aus der Zeit vor deinem Auszug')
  await check(caro.page, 'invite-before-exit')
  const { code } = await createInvite(page.context(), hid)
  await caro.page.goto(`/invite/${code}`)
  await caro.page.getByRole('button', { name: 'Beitreten' }).click()
  await expect(caro.page.getByRole('heading', { name: 'WG Sonnenweg' })).toBeVisible()
})

test('auch beim eigenen Auszug erfährt eine Admin-Person, dass alle Links enden, und wer ihn eingetragen hat', async ({ page, newPerson }) => {
  const { hid, url, anna, ben, caro, moveOut } = await flat(page, newPerson)
  for (const { id } of [ben, caro]) await api(page.context(), 'PATCH', `/households/${hid}/members/${id}`, { role: 'admin' })
  await page.goto(url(`/members/${anna.id}/exit`))
  await page.getByLabel('Letzter Tag in der WG').fill(day(3))
  await page.getByRole('button', { name: 'Speichern' }).click()
  await expect(page.getByText('Alle bisherigen Einladungslinks gelten nicht mehr')).toBeVisible()

  await moveOut(ben, day(5))
  await ben.page.goto(url(`/members/${ben.id}/exit`))
  await expect(ben.page.getByText('Eine andere Admin-Person hat deinen Auszug eingetragen')).toBeVisible()
  await expect(ben.page.getByRole('button', { name: 'Auszug zurücknehmen' })).toBeVisible()
  await check(ben.page, 'exit-set-by-other-admin')
})

test('auch wer die Adminrolle verliert, kennt danach keinen gültigen Link', async ({ page, newPerson }) => {
  const { hid, url, ben } = await flat(page, newPerson)
  await api(page.context(), 'PATCH', `/households/${hid}/members/${ben.id}`, { role: 'admin' })
  await page.goto(url('/household'))
  await expect(page.getByLabel('Einladungslink')).toHaveCount(1)
  await page.getByRole('button', { name: 'Ben bearbeiten' }).click()
  await page.getByLabel('Rolle').selectOption('member')
  await page.getByRole('button', { name: 'Speichern' }).first().click()
  await expect(page.getByText('Alle bisherigen Einladungslinks gelten nicht mehr')).toBeVisible()
  await expect(page.getByLabel('Einladungslink')).toHaveCount(0)
})

test('zehn Einladungen sind genug', async ({ page, newPerson }) => {
  const { hid, url } = await flat(page, newPerson)
  for (let i = 1; i < 10; i++) await createInvite(page.context(), hid)
  await page.goto(url('/household'))
  await page.getByRole('button', { name: 'Einladungslink erstellen' }).click()
  await expect(page.getByRole('alert')).toContainText('Mehr als 10 offene Einladungen gehen nicht')
  await check(page, 'invites-limit')
})

test('den Auszug durch eine Admin-Person nimmt Caro nicht selbst zurück', async ({ page, newPerson }) => {
  const { url, caro, moveOut } = await flat(page, newPerson)
  await moveOut(caro, day(5))
  await caro.page.goto(url(`/members/${caro.id}/exit`))
  await expect(caro.page.getByText('Eine Admin-Person hat deinen Auszug eingetragen')).toBeVisible()
  await expect(caro.page.getByRole('button', { name: 'Auszug zurücknehmen' })).toBeHidden()
  await check(caro.page, 'exit-set-by-admin')
  await caro.page.getByLabel('Letzter Tag in der WG').fill(day(2))
  await caro.page.getByRole('button', { name: 'Speichern' }).click()
  await expect(caro.page.getByRole('listitem').filter({ hasText: 'Caro' })).toContainText('Zieht aus am')
  await page.goto(url(`/members/${caro.id}/exit`))
  await expect(page.getByRole('button', { name: 'Auszug zurücknehmen' })).toBeVisible()
})

test('nach einem abgelehnten Abschluss steht der Grund beim offenen Betrag', async ({ page, newPerson }) => {
  const { url, anna, caro, moveOut, expense } = await flat(page, newPerson)
  await moveOut(caro)
  await page.goto(url(`/members/${caro.id}/settlement`))
  await page.getByRole('button', { name: 'Abrechnung abschliessen' }).click()
  // Meanwhile, somebody adds what was forgotten.
  await expense(anna, 6000, 'Strom', { date: day(-10) })
  await page.getByRole('button', { name: 'Endgültig abschliessen?' }).click()
  const balance = page.getByRole('region', { name: 'Saldo' })
  await expect(balance).toContainText('CHF 20.00')
  await expect(page.getByRole('button', { name: 'Abrechnung abschliessen' })).toBeHidden()
  await expect(page.getByRole('alert')).toContainText('Abschliessen geht erst, wenn alles ausgeglichen ist')
  await expect(page.getByRole('alert')).toBeInViewport()
  await check(page, 'settlement-close-refused')

  await page.getByRole('button', { name: 'Caro zahlt dir CHF 20.00: als bezahlt markieren' }).click()
  await expect(page.getByRole('button', { name: 'Abrechnung abschliessen' })).toBeVisible()
  await expect(page.getByRole('alert')).toBeHidden()
})

test('eine lange Schlussabrechnung kommt in Seiten; auf die Person selbst lässt sich nichts verteilen', async ({ page, newPerson }) => {
  const { hid, url, anna, caro, moveOut, expense } = await flat(page, newPerson)
  await expense(anna, 6000, 'Die älteste', { date: day(-30) })
  await db(
    `with e as (
       insert into entries (id, household_id, kind, date, description, amount, payer_id, split, created_at)
       select gen_random_uuid(), $1, 'expense', current_date - 10, 'Einkauf ' || i, 300, $2, '{"mode":"equal","memberIds":[]}', now()
       from generate_series(1, 55) i returning id)
     insert into entry_shares select $1, id, $3, 300 from e`,
    [hid, anna.id, caro.id],
  )
  await moveOut(caro)
  await page.goto(url(`/members/${caro.id}/settlement`))
  const bookings = page.getByRole('list', { name: 'Buchungen' }).getByRole('listitem')
  await expect(bookings).toHaveCount(50)
  await expect(page.getByRole('main')).toContainText('CHF 185.00')
  await page.getByRole('button', { name: 'Ältere zeigen' }).click()
  await expect(bookings).toHaveCount(56)
  await expect(page.getByText('Die älteste')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ältere zeigen' })).toBeHidden()

  const { code } = await createInvite(page.context(), hid)
  await api(caro.context, 'POST', `/invites/${code}/accept`)
  await page.goto(url(`/members/${caro.id}/write-off`))
  await page.getByRole('button', { name: 'Vorschau ansehen' }).click()
  await page.getByRole('button', { name: 'CHF 185.00 abschreiben' }).click()
  await expect(page.getByRole('alert')).toContainText('Sie ist wieder eingezogen')
  await check(page, 'write-off-same-person')
})

test('ohne Platz für weitere Buchungen sagt eine wiederkehrende Ausgabe, warum sie pausiert', async ({ page, newPerson }) => {
  const { hid, url, anna } = await flat(page, newPerson)
  const id = randomUUID()
  await api(page.context(), 'POST', `/households/${hid}/recurring`, {
    id,
    description: 'Miete',
    amount: 210000,
    payerId: anna.id,
    split: { mode: 'equal', memberIds: 'all' },
    rhythm: { unit: 'month', interval: 1 },
    startOn: day(1),
  })
  await db(`update recurring_expenses set paused_reason = 'ENTRY_LIMIT', start_on = start_on - 3 where id = $1`, [id])
  await page.goto(url('/money'))
  await expect(page.getByText('so viele Buchungen, wie dieser Server erlaubt')).toBeVisible()
  await check(page, 'money-entry-limit')
  await page.getByRole('link', { name: 'Miete bearbeiten' }).click()
  await expect(page.getByText('Sobald wieder Platz ist')).toBeVisible()
  await check(page, 'recurring-entry-limit')
})
