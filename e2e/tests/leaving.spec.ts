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

const cents = (text: string) => (text.includes('−') ? -1 : 1) * Number(text.replace(/\D/g, ''))

test('die Schlussabrechnung rechnet sich vor, und Caro kann die Buchungen ansehen', async ({ page, newPerson }) => {
  const { hid, url, anna, ben, caro, moveOut, expense, balances } = await flat(page, newPerson)
  await expense(anna, 180_000, 'Miete')
  await expense(caro, 9_000, 'Strom')
  const payment = { id: randomUUID(), payerId: caro.id, toId: anna.id, amount: 20_000 }
  await api(page.context(), 'POST', `/households/${hid}/payments`, payment)
  await moveOut(caro)
  const debt = { id: randomUUID(), amount: 4_000, split: { mode: 'equal', memberIds: [anna.id, ben.id] } }
  await api(page.context(), 'POST', `/households/${hid}/members/${caro.id}/write-off`, debt)
  expect((await balances())[2]).toBe(-30_000)

  await page.goto(url(`/members/${caro.id}/settlement`))
  for (const view of [page, caro.page]) {
    if (view === caro.page) await view.goto('/')
    const rows = view.getByRole('list', { name: 'Buchungen' }).getByRole('listitem')
    await expect(rows).toHaveCount(4)
    const shown = await rows.locator('.money').allTextContents()
    expect(shown.map(cents).reduce((sum, amount) => sum + amount)).toBe(-30_000)
    await expect(view.getByRole('region', { name: 'Saldo' })).toContainText('CHF 300.00')
    await expect(rows.filter({ hasText: 'Miete' })).toContainText('CHF 600.00 von CHF 1’800.00')
  }
  await check(page, 'settlement-effects')
  await check(caro.page, 'settlement-effects-own')

  await caro.page.getByRole('link', { name: /^Miete/ }).click()
  await expect(caro.page.getByRole('heading', { name: 'Miete' })).toBeVisible()
  await expect(caro.page.getByRole('list', { name: 'Aufgeteilt auf' })).toContainText('Ben')
  await expect(caro.page.getByRole('button', { name: 'Löschen' })).toHaveCount(0)
  await check(caro.page, 'settlement-entry')
  await caro.page.getByRole('link', { name: 'Zurück' }).click()
  await expect(caro.page.getByRole('heading', { name: 'Deine Schlussabrechnung' })).toBeVisible()
})

test('nach dem Auszug einen Teilbetrag melden und wieder löschen', async ({ page, newPerson }) => {
  const { caro, caroOwes, moveOut, balances } = await flat(page, newPerson)
  await caroOwes()
  await moveOut(caro)
  const own = caro.page
  await own.goto('/')
  const row = own.getByRole('list', { name: 'Noch zu zahlen' }).getByRole('listitem').filter({ hasText: 'Ben' })
  await row.getByRole('button', { name: /Teilbetrag/ }).click()
  const amount = row.getByRole('textbox', { name: 'Betrag' })
  await amount.fill('30.05')
  await row.getByRole('button', { name: 'Teilbetrag speichern' }).click()
  await expect(row.getByRole('alert')).toContainText('Gib höchstens den offenen Betrag ein')
  await check(own, 'transfer-part')
  await amount.fill('12.50')
  await row.getByRole('button', { name: 'Teilbetrag speichern' }).dblclick()
  await expect(row).toContainText('CHF 17.50')
  await expect(row.getByRole('textbox')).toHaveCount(0)
  expect(await balances()).toEqual([1500, 1750, -3250])

  await own.getByRole('link', { name: /^Du an Ben/ }).click()
  await check(own, 'settlement-own-payment')
  await own.getByRole('button', { name: 'Löschen' }).click()
  await own.getByRole('button', { name: 'Wirklich löschen?' }).click()
  await expect(row).toContainText('CHF 30.00')
  expect(await balances()).toEqual([1500, 3000, -4500])
})

test('ein Doppelklick markiert nur eine Zahlung', async ({ page, newPerson }) => {
  const { caro, caroOwes, moveOut, balances } = await flat(page, newPerson)
  await caroOwes()
  await moveOut(caro)
  await caro.page.goto('/')
  const rows = caro.page.getByRole('list', { name: 'Noch zu zahlen' }).getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await caro.page.getByRole('button', { name: 'Du zahlst Ben CHF 30.00: als bezahlt markieren' }).click({ clickCount: 2, delay: 80 })
  await expect(rows).toHaveCount(1)
  expect(await balances()).toEqual([1500, 0, -1500])
})

test('wer zweimal hier wohnte, ist überall zu unterscheiden', async ({ page, newPerson }) => {
  const { hid, url, caro, caroOwes, moveOut } = await flat(page, newPerson)
  await caroOwes()
  await moveOut(caro)
  const { code } = await createInvite(page.context(), hid)
  await api(caro.context, 'POST', `/invites/${code}/accept`)
  await page.goto(url('/money'))
  const balances = page.getByRole('list', { name: 'Salden' }).getByRole('listitem')
  await expect(balances.filter({ hasText: 'Caro (bis' })).toContainText('schuldet CHF 45.00')
  await expect(balances.getByText('Caro', { exact: true })).toHaveCount(1)
  await expect(page.getByRole('list', { name: 'So gleicht ihr aus' })).toContainText('Caro (bis')
  await check(page, 'money-same-name')
  await page.goto(url('/money/payment'))
  await expect(page.getByRole('radio', { name: /^Caro \(bis/ }).first()).toBeVisible()
  await check(page, 'payment-same-name')
  await page.goto(url('/household'))
  await expect(page.getByRole('list', { name: 'Ausgezogen' })).toContainText('Caro')
  await check(page, 'household-same-name')
})
