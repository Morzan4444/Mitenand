import { z } from 'zod'

const limit = (fallback: number) => z.coerce.number().int().min(0).default(fallback)

const schema = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
    UPLOAD_DIR: z.string().default('./uploads'),
    // 0 disables a limit.
    LIMIT_RECEIPT_MB_PER_HOUSEHOLD: limit(250),
    LIMIT_MEMBERS: limit(15),
    LIMIT_HOUSEHOLDS_PER_USER: limit(5),
    LIMIT_HOUSEHOLDS_TOTAL: limit(500),
    LIMIT_EMAILS_PER_DAY: limit(200),
  })
  .transform(({ PUBLIC_URL, ...config }, ctx) => {
    if (!PUBLIC_URL && config.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['PUBLIC_URL'], message: 'required in production' })
      return z.NEVER
    }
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
