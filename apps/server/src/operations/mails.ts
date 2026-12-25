import { formatAmount } from '@wg-app/money'
import type { Config } from '../config.js'

interface InactivityWarning {
  householdId: string
  householdName: string
  /** YYYY-MM-DD */
  deletedOn: string
  currency: string
  hasOpenBalances: boolean
  /** Of the person who gets the mail, in cents; positive: they get money. */
  balance: number
  /** Not for people whose settlement is closed. */
  mayOpen: boolean
}

export function inactivityMail(config: Config, warning: InactivityWarning) {
  const { householdId, householdName, deletedOn, currency, hasOpenBalances, balance, mayOpen } = warning
  const account = `${config.PUBLIC_URL}/account`
  const amount = `Du ${balance > 0 ? 'bekommst' : 'schuldest'} noch ${formatAmount(Math.abs(balance), currency)}. `
  const loss = hasOpenBalances
    ? `Achtung: Es gibt noch offene Salden. Auch sie gehen dabei verloren. ${balance === 0 ? '' : amount}Danach zeigt die App nicht mehr, wer wem noch wie viel schuldet.\n\n`
    : ''
  // Opening exactly this address counts as activity, unlike the start page, which may show another household.
  const whatToDo = mayOpen
    ? `${loss}Braucht ihr die WG noch? Dann öffne sie einfach einmal:

${config.PUBLIC_URL}/h/${householdId}

Wenn du deine Daten behalten möchtest${balance === 0 ? '' : ', zum Beispiel als Beleg für den offenen Betrag'}, kannst du sie vorher in deinem Konto exportieren:`
    : `Deine Abrechnung in dieser WG ist abgeschlossen, darum kannst du die WG nicht mehr öffnen. Wenn du deine Buchungen behalten möchtest, kannst du sie vorher in deinem Konto exportieren:`
  return {
    subject: 'Eine unbenutzte WG wird bald gelöscht',
    text: `Hallo

Die WG «${householdName}» wurde schon lange nicht mehr benutzt. Sie wird frühestens am ${formatDay(deletedOn)} mit allen Buchungen und Belegfotos gelöscht.

${whatToDo}

${account}

Dein Konto bleibt bestehen.
`,
  }
}

export type LimitName = 'households' | 'receipts' | 'storage' | 'emails'

const limitTexts: Record<LimitName, [subject: string, text: string]> = {
  households: ['WGs auf dem Server', 'Ist die Grenze erreicht, kann niemand mehr eine WG erstellen (LIMIT_HOUSEHOLDS_TOTAL).'],
  receipts: [
    'Belegfotos einer WG',
    'Das betrifft mindestens eine WG. Ist die Grenze erreicht, kann sie keine Fotos mehr hochladen (LIMIT_RECEIPT_MB_PER_HOUSEHOLD).',
  ],
  storage: [
    'Belegfotos aller WGs',
    'Ist die Grenze erreicht, kann niemand mehr Fotos hochladen (LIMIT_RECEIPT_GB_TOTAL).',
  ],
  emails: [
    'E-Mails pro Tag',
    'Ist die Grenze erreicht, warten weitere E-Mails bis Mitternacht UTC, auch solche zum Registrieren (LIMIT_EMAILS_PER_DAY).',
  ],
}

export function operatorMail(config: Config, limit: LimitName) {
  const [title, consequence] = limitTexts[limit]
  return {
    subject: `Grenze bald erreicht: ${title}`,
    text: `Hallo

Auf deinem Server ${config.PUBLIC_URL} sind mindestens 80 Prozent einer Grenze erreicht: ${title}.

${consequence}

Zu jeder Grenze kommt höchstens eine solche E-Mail pro Tag.
`,
  }
}

const formatDay = (day: string) => day.split('-').reverse().join('.')
