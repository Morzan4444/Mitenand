import { dueDates, MoneyError, nextDueDate } from '../src/index.ts'

afterEach(() => vi.unstubAllEnvs())

const monthly = { unit: 'month', interval: 1 } as const

test('monatlich ab Monatsende rechnet immer ab dem Start', () => {
  expect(dueDates(monthly, '2027-01-31', null, '2027-03-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
})

test('nur Termine strikt nach after, bis und mit until', () => {
  expect(dueDates(monthly, '2027-01-31', '2027-02-28', '2027-04-30')).toEqual(['2027-03-31', '2027-04-30'])
  expect(dueDates(monthly, '2027-01-15', '2027-01-14', '2027-02-14')).toEqual(['2027-01-15'])
})

test('vor dem Start ist nichts fällig', () => {
  expect(dueDates(monthly, '2027-05-01', null, '2027-04-30')).toEqual([])
})

test('alle zwei Wochen über Jahreswechsel und Sommerzeit', () => {
  const rhythm = { unit: 'week', interval: 2 } as const
  expect(dueDates(rhythm, '2026-12-24', null, '2027-01-21')).toEqual(['2026-12-24', '2027-01-07', '2027-01-21'])
  expect(dueDates(rhythm, '2027-03-21', null, '2027-04-04')).toEqual(['2027-03-21', '2027-04-04'])
})

test('alle drei Monate', () => {
  expect(dueDates({ unit: 'month', interval: 3 }, '2027-11-30', null, '2028-05-31')).toEqual([
    '2027-11-30',
    '2028-02-29',
    '2028-05-30',
  ])
})

test('jährlich ab dem 29. Februar', () => {
  expect(dueDates({ unit: 'year', interval: 1 }, '2028-02-29', null, '2032-02-29')).toEqual([
    '2028-02-29',
    '2029-02-28',
    '2030-02-28',
    '2031-02-28',
    '2032-02-29',
  ])
})

test.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/Zurich'])('unabhängig von der Zeitzone %s', (zone) => {
  vi.stubEnv('TZ', zone)
  expect(dueDates({ unit: 'week', interval: 1 }, '2027-03-27', null, '2027-04-03')).toEqual(['2027-03-27', '2027-04-03'])
  expect(dueDates(monthly, '2027-10-31', null, '2027-11-30')).toEqual(['2027-10-31', '2027-11-30'])
})

test.each([0, -1, 1.5, Number.NaN, 121, 1e300])('lehnt das Intervall %s ab', (interval) => {
  const call = () => dueDates({ unit: 'week', interval }, '2027-01-01', null, '2027-02-01')
  expect(call).toThrow(MoneyError)
  expect(call).toThrow(expect.objectContaining({ code: 'INVALID_INTERVAL' }))
})

test('das längste Intervall ist 120', () => {
  expect(dueDates({ unit: 'month', interval: 120 }, '2027-01-31', null, '2037-01-31')).toEqual(['2027-01-31', '2037-01-31'])
})

test('der nächste Termin liegt strikt nach after, ohne after ist es der Start', () => {
  expect(nextDueDate(monthly, '2027-01-31', null)).toBe('2027-01-31')
  expect(nextDueDate(monthly, '2027-01-31', '2027-01-30')).toBe('2027-01-31')
  expect(nextDueDate(monthly, '2027-01-31', '2027-01-31')).toBe('2027-02-28')
  expect(nextDueDate({ unit: 'year', interval: 120 }, '2027-01-31', '2027-01-31')).toBe('2147-01-31')
  expect(() => nextDueDate({ unit: 'week', interval: 0 }, '2027-01-31', null)).toThrow(MoneyError)
})
