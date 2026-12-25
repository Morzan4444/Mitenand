import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../src/config.js'

// Whoever runs the app only sees these files: a setting missing there cannot be used.
const read = (name: string) => readFileSync(join(import.meta.dirname, '../../..', name), 'utf8')
const [example, compose, readme] = [read('.env.example'), read('compose.yaml'), read('README.md')]

const defaults = loadConfig({ DATABASE_URL: 'postgres://user@db:5432/wgapp' })
const names = [...Object.keys(defaults), 'SMTP_URL', 'MAIL_FROM', 'IMPRINT_URL', 'PRIVACY_URL']
const limits = Object.entries(defaults).filter(([name]) => name.startsWith('LIMIT_'))
/** Set by compose.yaml or by the image, not by the user. */
const INTERNAL = ['DATABASE_URL', 'NODE_ENV', 'PORT', 'UPLOAD_DIR', 'WEB_DIR']

test.each(names)('%s steht in .env.example und im README', (name) => {
  expect(example).toMatch(new RegExp(`^(# )?${name}=`, 'm'))
  expect(readme).toContain(`| \`${name}\` |`)
})

test.each(names.filter((name) => !INTERNAL.includes(name)))('compose.yaml gibt %s an die App weiter', (name) => {
  expect(compose).toMatch(new RegExp(`^ {6}${name}: \\$\\{${name}:[-?]`, 'm'))
})

test.each(limits)('%s hat überall den Standardwert %s', (name, value) => {
  expect(example).toContain(`Standard: ${value}\n${name}=${value}\n`)
  expect(readme).toContain(`| \`${name}\` | \`${value}\` |`)
})

test('es gibt keine Grenze, welche die App nicht kennt', () => {
  const known = new Set(limits.map(([name]) => name))
  const mentioned = [example, compose, readme].flatMap((text) => text.match(/\bLIMIT_[A-Z_]*[A-Z]\b/g) ?? [])
  expect(mentioned.filter((name) => !known.has(name))).toEqual([])
})
