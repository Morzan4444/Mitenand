import { ApiError, call } from '../src/api/client'
import { de, errorText, formatDay, t } from '../src/i18n/de'

const sources = import.meta.glob<string>('../src/i18n/**/*.ts', { query: '?raw', import: 'default', eager: true })
const modules = import.meta.glob<Record<string, object>>('../src/i18n/texts/*.ts', { eager: true })
/** The keys of every text file. */
const keysByFile = Object.values(modules).map((module) => Object.values(module).flatMap((texts) => Object.keys(texts)))

test('kein «ß» in den Texten', () => {
  for (const [file, source] of Object.entries(sources)) {
    // The comment that sets the rule names the character.
    expect(source.replace('never "ß"', ''), file).not.toContain('ß')
  }
})

test('jeder Schlüssel steht in genau einer Datei', () => {
  expect(keysByFile.flat().sort()).toEqual(Object.keys(de).sort())
})

test('jeder Bereich steht in genau einer Datei', () => {
  const areas = keysByFile.flatMap((keys) => [...new Set(keys.map((key) => key.split('.')[0]))])
  expect(areas).toEqual([...new Set(areas)])
})

test('setzt Werte ein und formatiert Tage', () => {
  expect(t('members.since', { date: formatDay('2026-12-24') })).toBe('Seit 24. Dezember 2026')
})

test('unbekannte Fehlercodes erhalten einen allgemeinen Text', () => {
  expect(errorText('ADMIN_REQUIRED')).toBe('Das dürfen nur Admins.')
  expect(errorText('NEU_IM_SERVER')).toBe(errorText('fallback'))
  expect(errorText('toString')).toBe(errorText('fallback'))
})

test.each([
  ['Fehler des Servers', { error: { code: 'LAST_ADMIN', message: 'x' } }, 409, 'LAST_ADMIN'],
  ['fremde Antwort eines Proxys', '<html>', 502, 'UNKNOWN'],
])('%s', async (_, error, status, code) => {
  const failed = call(Promise.resolve({ error, response: new Response(null, { status }) }))
  await expect(failed).rejects.toEqual(new ApiError(status, code))
  await expect(failed).rejects.toMatchObject({ status, code })
})

test('ohne Verbindung', async () => {
  await expect(call(Promise.reject(new TypeError('fetch failed')))).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
})
