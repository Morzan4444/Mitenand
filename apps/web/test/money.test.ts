import type { EntryContent, Template } from '../src/api/money'
import type { Household, Member } from '../src/api/queries'
import { peopleFor, mergeDraft, readExpense, type ExpenseDraft } from '../src/features/money/expense'
import { describeChange } from '../src/features/money/history'
import { People } from '../src/features/money/people'
import { emptySplit, readSplit, toDraft } from '../src/features/money/split'
import { describeRhythm, missedDates } from '../src/features/recurring/rhythm'
import { newId } from '../src/api/client'
import { preparePhoto } from '../src/api/photos'

const member = (id: string, name: string, more: Partial<Member> = {}): Member => ({
  id,
  name,
  role: 'member',
  joinedOn: '2026-01-01',
  leftOn: null,
  status: 'active',
  exitSetByAdmin: false,
  isSelf: false,
  ...more,
})
const anna = member('a', 'Anna')
const ben = member('b', 'Ben')
const caro = member('c', 'Caro', { joinedOn: '2026-06-01' })
const members = [anna, ben, caro]
const household = { id: 'h', name: 'WG', currency: 'CHF', timezone: 'Europe/Zurich', me: { id: 'a' } } as Household
const draft: ExpenseDraft = { date: '2026-07-01', description: 'Tee', amount: 1000, payerId: 'a', split: emptySplit }
const today = '2026-07-01'

describe('Beteiligte nach Datum', () => {
  test('ohne eigene Wahl alle, die dann hier wohnen; wer fehlt, wird genannt', () => {
    expect(peopleFor(draft, members, today).absent).toEqual([])
    const early = peopleFor({ ...draft, date: '2026-05-31' }, members, today)
    expect(early.people).toEqual([anna, ben])
    expect(early.absent).toEqual([caro])
  })

  test('ein unvollständiges Datum nimmt niemanden heraus', () => {
    expect(peopleFor({ ...draft, date: '' }, members, today).people).toHaveLength(3)
  })

  test('wer nicht gewählt ist, fehlt auch nicht', () => {
    const chosen = { ...draft, date: '2026-05-31', split: { ...emptySplit, chosen: ['a', 'b'] } }
    expect(peopleFor(chosen, members, today).absent).toEqual([])
  })

  test('eine abgeschlossene Person kann nicht mehr dabei sein', () => {
    const closed = { ...ben, leftOn: '2026-06-30', status: 'closed' as const }
    expect(peopleFor({ ...draft, date: '2026-06-15' }, [anna, closed], today).people).toEqual([anna])
  })

  test('ohne zahlende Person oder Beteiligte lässt sich nichts speichern', () => {
    expect(() => readExpense({ ...draft, payerId: 'c' }, [anna, ben])).toThrow('NO_PAYER')
    expect(() => readExpense({ ...draft, split: { ...emptySplit, chosen: [] } }, members)).toThrow('NO_PARTICIPANTS')
  })
})

describe('Aufteilung', () => {
  test('nach Anteilen, ohne Personen mit 0', () => {
    const split = { ...emptySplit, mode: 'weights' as const, weights: { a: '2', c: '0' } }
    expect(readSplit(split, 900, members)).toEqual({
      split: { mode: 'weights', weights: [{ memberId: 'a', weight: 2 }, { memberId: 'b', weight: 1 }] },
      shares: [{ memberId: 'a', amount: 600 }, { memberId: 'b', amount: 300 }],
      rest: 0,
    })
  })

  test('feste Beträge zeigen den Rest in beide Richtungen', () => {
    const exact = (amounts: Record<string, number | null>) => readSplit({ ...emptySplit, mode: 'exact', amounts }, 1000, members)
    expect(exact({ a: 700, b: null }).rest).toBe(300)
    expect(exact({ a: 700, b: 400 }).rest).toBe(-100)
    expect(exact({ a: 700, b: 300 })).toMatchObject({ rest: 0, shares: [{ amount: 700 }, { amount: 300 }] })
  })

  test('eine gespeicherte Aufteilung kommt unverändert zurück', () => {
    const split = { mode: 'weights' as const, weights: [{ memberId: 'b', weight: 3 }] }
    expect(readSplit(toDraft(split), 100, members).split).toEqual(split)
  })
})

test('ein neuer Stand ersetzt nur, was hier nicht bearbeitet wurde', () => {
  const now = { ...draft, amount: 2000, description: 'Kaffee' }
  expect(mergeDraft({ ...draft, description: 'Tee und Honig' }, draft, now)).toEqual({
    ...draft,
    amount: 2000,
    description: 'Tee und Honig',
  })
})

test('der Verlauf nennt jede Änderung mit altem und neuem Wert', () => {
  const before: EntryContent = {
    date: '2026-07-01',
    description: 'Tee',
    amount: 1000,
    payerId: 'a',
    toId: null,
    direction: null,
    split: { mode: 'equal', memberIds: ['a', 'b'] },
    shares: [{ memberId: 'a', amount: 500 }, { memberId: 'b', amount: 500 }],
  }
  const after: EntryContent = {
    ...before,
    date: '2026-07-02',
    payerId: 'b',
    split: { mode: 'exact', shares: [] },
    shares: [{ memberId: 'a', amount: 400 }, { memberId: 'c', amount: 600 }],
  }
  expect(describeChange(before, after, new People(members, household))).toEqual([
    'Datum: 2. Juli 2026 statt 1. Juli 2026',
    'Bezahlt von: Ben statt Anna',
    'Aufteilung: Feste Beträge statt Gleichmässig',
    'Anteil von Anna: CHF\u00a04.00 statt CHF\u00a05.00',
    'Ben ist nicht mehr dabei, vorher CHF\u00a05.00',
    'Caro ist neu dabei mit CHF\u00a06.00',
  ])
})

test('auch andere Anteile bei gleichen Beträgen stehen im Verlauf', () => {
  const weights = (a: number, b: number): EntryContent => ({
    date: '2026-07-01',
    description: 'Tee',
    amount: 1000,
    payerId: 'a',
    toId: null,
    direction: null,
    split: { mode: 'weights', weights: [{ memberId: 'a', weight: a }, { memberId: 'b', weight: b }] },
    shares: [{ memberId: 'a', amount: 500 }, { memberId: 'b', amount: 500 }],
  })
  const people = new People(members, household)
  expect(describeChange(weights(1, 1), weights(2, 2), people)).toEqual(['Anteile: Anna 2, Ben 2 statt Anna 1, Ben 1'])
})

test('Salden stehen immer auch in Worten', () => {
  const people = new People(members, household)
  expect(people.balance('a', 500)).toBe('bekommst CHF\u00a05.00')
  expect(people.balance('b', -500)).toBe('schuldet CHF\u00a05.00')
  expect(people.balance('b', 0)).toBe('ausgeglichen')
})

test.each([
  ['month', 1, '2027-01-01', 'jeden Monat am 1.'],
  ['month', 3, '2027-01-31', 'alle 3 Monate am 31. (in kürzeren Monaten am letzten Tag)'],
  ['week', 1, '2026-12-24', 'jede Woche am Donnerstag'],
  ['week', 2, '2026-12-27', 'alle 2 Wochen am Sonntag'],
  ['year', 1, '2026-07-01', 'jedes Jahr am 1. Juli'],
] as const)('Rhythmus in Worten: %s %i', (unit, interval, startOn, text) => {
  expect(describeRhythm({ unit, interval }, startOn)).toBe(text)
})

test('ausgefallene Termine: vom ersten nicht gebuchten bis gestern', () => {
  const template = { rhythm: { unit: 'week', interval: 1 }, startOn: '2026-06-01', endOn: null } as Template
  expect(missedDates({ ...template, nextDueOn: '2026-06-15' }, '2026-06-29')).toEqual(['2026-06-15', '2026-06-22'])
  expect(missedDates({ ...template, nextDueOn: '2026-06-29' }, '2026-06-29')).toEqual([])
  expect(missedDates({ ...template, nextDueOn: null }, '2026-06-29')).toEqual([])
  // Without room, the date of today does not wait for a booking either.
  const full = { ...template, pausedReason: 'ENTRY_LIMIT' as const }
  expect(missedDates({ ...full, nextDueOn: '2026-06-29' }, '2026-06-29')).toEqual(['2026-06-29'])
  expect(missedDates({ ...full, nextDueOn: '2026-07-06' }, '2026-06-29')).toEqual([])
})

test('IDs entstehen auch ohne HTTPS', () => {
  const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
  expect(newId()).toMatch(uuid)
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
  try {
    expect(newId()).toMatch(uuid)
  } finally {
    vi.unstubAllGlobals()
  }
})

// jsdom cannot read pictures, like a browser without the memory or the decoder for them.
describe('Fotos, die der Browser nicht verkleinern kann', () => {
  const file = (name: string, type: string, size: number) => new File([new Uint8Array(size)], name, { type })

  test('gehen unverändert auf den Weg, solange sie nicht zu gross sind', async () => {
    const photo = file('a.jpg', 'image/jpeg', 2_000_000)
    expect(await preparePhoto(photo)).toBe(photo)
    await expect(preparePhoto(file('a.jpg', 'image/jpeg', 11_000_000))).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
  })

  test('HEIC und anderes werden unterschieden', async () => {
    await expect(preparePhoto(file('IMG_1.HEIC', '', 10))).rejects.toMatchObject({ code: 'HEIC' })
    await expect(preparePhoto(file('a.pdf', 'application/pdf', 10))).rejects.toMatchObject({ code: 'UNSUPPORTED_IMAGE' })
  })
})
