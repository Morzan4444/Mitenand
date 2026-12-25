import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { openSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'

const ROOT = join(import.meta.dirname, '../..')
// Every run has its own container and with it its own ports.
const PORT = 3000
export const BASE_URL = `http://localhost:${PORT}`

/** One for each project in playwright.config.ts, because an address can only have one account. */
export const OPERATORS = ['phone', 'desktop'].map((project) => `operator-${project}@example.com`)

/** A fresh database next to the development one. */
export async function createDatabase() {
  const adminUrl = process.env.DATABASE_URL
  if (!adminUrl) throw new Error('DATABASE_URL is not set; run the tests with ./dev e2e')
  const name = `e2e_${randomBytes(8).toString('hex')}`
  await query(adminUrl, `create database ${name}`)
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  return { url: url.href, drop: () => query(adminUrl, `drop database ${name} with (force)`) }
}

export async function query(url: string, text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    return (await client.query(text, values)).rows
  } finally {
    await client.end()
  }
}

export async function buildWebApp(outDir: string) {
  const child = spawn('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: join(ROOT, 'apps/web'),
    stdio: 'inherit',
  })
  const code = await new Promise((resolve) => child.once('exit', resolve))
  if (code !== 0) throw new Error(`vite build failed with ${code}`)
}

/** The real server. Its log goes to `logFile` and is only shown when it does not start. */
export async function startServer(options: { databaseUrl: string; webDir: string; logFile: string; port?: number }) {
  const port = options.port ?? PORT
  const url = `http://localhost:${port}`
  const log = openSync(options.logFile, 'a')
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: join(ROOT, 'apps/server'),
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      PUBLIC_URL: url,
      DATABASE_URL: options.databaseUrl,
      // All tests share one address, so limits per address would stop them. The server tests cover these limits.
      LIMIT_REQUESTS_PER_MINUTE: '0',
      LIMIT_EMAILS_PER_DAY: '0',
      OPERATOR_EMAILS: OPERATORS.join(),
      IMPRINT_URL: 'https://example.com/impressum',
      PRIVACY_URL: 'https://example.com/datenschutz',
      WEB_DIR: options.webDir,
      UPLOAD_DIR: join(dirname(options.logFile), 'uploads'),
      // Nobody listens there, so mails stay in email_outbox, where the tests read them.
      SMTP_URL: 'smtp://127.0.0.1:1',
      MAIL_FROM: 'wg@example.com',
    },
  })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const stop = async () => {
    child.kill('SIGTERM')
    await exited
  }
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    if (await fetch(`${url}/healthz`).then((res) => res.ok, () => false)) return { url, stop }
    await sleep(100)
  }
  await stop()
  throw new Error(`The server did not start:\n${await readFile(options.logFile, 'utf8')}`)
}
