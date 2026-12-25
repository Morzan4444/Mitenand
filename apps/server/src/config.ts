import { join } from 'node:path'
import { z } from 'zod'

const limit = (fallback: number) => z.coerce.number().int().min(0).default(fallback)

/** Number of trusted proxies; "true" stands for one. */
const proxies = z.preprocess(
  (value) => (value === 'true' ? 1 : value === 'false' ? 0 : value),
  z.coerce.number().int().min(0).max(10).default(0),
)

const emails = z
  .string()
  .default('')
  .transform((list) => list.toLowerCase().split(',').map((email) => email.trim()).filter(Boolean))
  .pipe(z.array(z.email()))

/** Without a slash at the end, so that a path can follow. The app cannot run below a path. */
const publicUrl = z.url({ protocol: /^https?$/ }).transform((value, ctx) => {
  const { origin, pathname, search, hash, username, password } = new URL(value)
  if (/[^/]/.test(pathname) || search || hash) {
    const message = 'must not contain a path, because the app only runs at the root of a domain'
    ctx.addIssue({ code: 'custom', message })
  }
  if (username || password) ctx.addIssue({ code: 'custom', message: 'must not contain a user name or password' })
  return origin
})

/** Shown as a link to everybody, so nothing that a browser would run. */
const link = z.url({ protocol: /^https?$/ })

const schema = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    PUBLIC_URL: publicUrl.optional(),
    UPLOAD_DIR: z.string().default('./uploads'),
    // The built web app; must be an absolute path.
    WEB_DIR: z.string().default(join(import.meta.dirname, '../../web/dist')),
    REGISTRATION_ENABLED: z.stringbool().default(true),
    // How many reverse proxies stand in front of the server, each adding to X-Forwarded-For. With 0
    // the header is ignored. Only set it if clients cannot reach the server directly.
    TRUST_PROXY: proxies,
    SMTP_URL: z.url({ protocol: /^smtps?$/ }).optional(),
    MAIL_FROM: z.string().optional(),
    // 0 disables a limit.
    LIMIT_RECEIPT_MB_PER_HOUSEHOLD: limit(250),
    LIMIT_RECEIPT_GB_TOTAL: limit(20),
    LIMIT_MEMBERS: limit(15),
    LIMIT_HOUSEHOLDS_PER_USER: limit(5),
    LIMIT_HOUSEHOLDS_TOTAL: limit(500),
    // For each account. A household that was never used gives its place back as soon as everybody has left.
    LIMIT_HOUSEHOLD_CREATIONS_PER_DAY: limit(5),
    LIMIT_EMAILS_PER_DAY: limit(200),
    // For valid entries; stops new expenses. For what else it means, see roomForEntries.
    LIMIT_ENTRIES_PER_HOUSEHOLD: limit(20_000),
    LIMIT_TEMPLATES_PER_HOUSEHOLD: limit(100),
    // For what is on the list, also checked. With removed items, a household keeps up to ten times as many.
    LIMIT_SHOPPING_ITEMS: limit(300),
    LIMIT_TASKS_PER_HOUSEHOLD: limit(1000),
    LIMIT_REQUESTS_PER_MINUTE: limit(300),
    // Links to texts about this server; without one, nothing is shown.
    IMPRINT_URL: link.optional(),
    PRIVACY_URL: link.optional(),
    // Whoever offers a changed version has to offer its source as well (AGPL, section 13).
    SOURCE_URL: link.default('https://github.com/Morzan4444/Mitenand'),
    // Separated by commas: who sees the numbers of the server and is warned about its limits.
    OPERATOR_EMAILS: emails,
  })
  .transform(({ PUBLIC_URL, ...config }, ctx) => {
    const need = (name: string, value: unknown, when: string) => {
      if (!value) ctx.addIssue({ code: 'custom', path: [name], message: `required ${when}` })
    }
    if (config.NODE_ENV === 'production') {
      need('PUBLIC_URL', PUBLIC_URL, 'in production')
      need('SMTP_URL', config.SMTP_URL, 'in production')
    }
    if (config.SMTP_URL) need('MAIL_FROM', config.MAIL_FROM, 'with SMTP_URL')
    return { ...config, PUBLIC_URL: PUBLIC_URL ?? `http://localhost:${config.PORT}` }
  })

export type Config = z.infer<typeof schema>

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // An empty variable counts as unset; coercion would turn it into 0 and disable a limit.
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim()))
  const result = schema.safeParse(set)
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    throw new Error(`Invalid configuration: ${issues.join('; ')}`)
  }
  return result.data
}
