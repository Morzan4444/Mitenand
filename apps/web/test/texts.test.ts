import { ApiError, call } from '../src/api/client'
import { errorText, formatDay, t } from '../src/i18n/de'
import source from '../src/i18n/de.ts?raw'

test('kein «ß» in den Texten', () => {
  // The comment at the top names the character.
  expect(source.split('\n').slice(1).join()).not.toContain('ß')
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
