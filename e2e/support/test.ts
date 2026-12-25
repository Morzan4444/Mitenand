import { randomBytes } from 'node:crypto'
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'
import { BASE_URL, query } from './stack.ts'

export { expect }
export const PASSWORD = 'richtig-langes-passwort'

/** Addresses are unique, because all tests share one database. */
export const newEmail = (name: string) =>
  `${name.toLowerCase().replace(/[^a-z]/g, '')}-${randomBytes(6).toString('hex')}@example.com`

export const db = (text: string, values?: unknown[]) => {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('global setup did not run')
  return query(url, text, values)
}

/** The path of the link in the latest mail to this address. Waits for the mail. */
export async function mailLink(email: string): Promise<string> {
  let link: string | undefined
  await expect
    .poll(async () => {
      const [mail] = await db('select text from email_outbox where "to" = $1 order by id desc limit 1', [email])
      return (link = /^http\S+$/m.exec(mail?.text ?? '')?.[0])
    })
    .toBeTruthy()
  const { pathname, hash } = new URL(link!)
  return pathname + hash
}

/**
 * Every test comes from the same IP address and would otherwise soon run into the limits per address.
 * Passes over rows that somebody else is just using: tests that wait for each other's rows in a
 * different order would block each other for ever.
 */
const forgetIpLimits = () =>
  db(`delete from throttles where key in (
    select key from throttles where key like '%:ip:%' or key like '%:ip-day:%' for update skip locked)`)

/** Calls the API as this browser context; fails on error responses. */
export async function api<T = unknown>(context: BrowserContext, method: string, path: string, data?: unknown) {
  const res = await context.request.fetch(`${BASE_URL}/api/v1${path}`, {
    method,
    headers: { origin: BASE_URL },
    ...(data !== undefined && { data }),
  })
  if (!res.ok()) throw new Error(`${method} ${path}: ${res.status()} ${await res.text()}`)
  return (res.status() === 200 || res.status() === 201 ? await res.json() : undefined) as T
}

/** A new account that is signed in within this context, created without the user interface. */
export async function signUp(context: BrowserContext, name: string) {
  const email = newEmail(name)
  await forgetIpLimits()
  await api(context, 'POST', '/auth/register', { email, name, password: PASSWORD })
  const token = new URLSearchParams((await mailLink(email)).split('#')[1]).get('token')
  await api(context, 'POST', '/auth/verify', { token, password: PASSWORD })
  return { email, name }
}

export const createHousehold = (context: BrowserContext, name: string) =>
  api<{ id: string; me: { id: string } }>(context, 'POST', '/households', { name })

export const createInvite = (context: BrowserContext, householdId: string) =>
  api<{ id: string; code: string }>(context, 'POST', `/households/${householdId}/invites`)

function watch(context: BrowserContext, violations: string[]) {
  context.on('console', (message) => {
    const text = message.text()
    // The recording of traces loads pictures again that the browser could not read. The app never does.
    if (text.startsWith("Connecting to 'blob:")) return
    if (text.includes('Content Security Policy')) violations.push(text)
  })
}

interface Fixtures {
  /** What the browser refused because of the Content-Security-Policy. A test fails if anything is left here. */
  violations: string[]
  /** Opens a separate browser session, as if on another person's device. */
  newPerson: () => Promise<Page>
}

export const test = base.extend<Fixtures & { limits: void }>({
  limits: [
    async ({}, use) => {
      await forgetIpLimits()
      await use()
    },
    { auto: true },
  ],
  violations: async ({}, use) => {
    const violations: string[] = []
    await use(violations)
    expect(violations).toEqual([])
  },
  context: async ({ context, violations }, use) => {
    watch(context, violations)
    await use(context)
  },
  newPerson: async ({ browser, violations }, use) => {
    const contexts: BrowserContext[] = []
    await use(async () => {
      const context = await browser.newContext()
      watch(context, violations)
      contexts.push(context)
      return context.newPage()
    })
    for (const context of contexts) await context.close()
  },
})
