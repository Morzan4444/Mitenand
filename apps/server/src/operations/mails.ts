import type { Config } from '../config.js'

interface InactivityWarning {
  householdName: string
  /** YYYY-MM-DD */
  deletedOn: string
  hasOpenBalances: boolean
}

export const inactivityMail = (config: Config, { householdName, deletedOn, hasOpenBalances }: InactivityWarning) => ({
  subject: 'Eure WG wird bald gelöscht',
  text: `Hallo

Die WG «${householdName}» wurde schon lange nicht mehr benutzt. Sie wird frühestens am ${formatDay(deletedOn)} mit allen Buchungen und Belegfotos gelöscht.
${hasOpenBalances ? '\nAchtung: Es gibt noch offene Salden. Auch sie gehen dabei verloren.\n' : ''}
Braucht ihr die WG noch? Dann öffnet sie einfach einmal:

${config.PUBLIC_URL}

Wenn du deine Daten behalten möchtest, kannst du sie vorher in deinem Konto exportieren. Dein Konto bleibt bestehen.
`,
})

export type LimitName = 'households' | 'receipts' | 'emails'

const limitTexts: Record<LimitName, [subject: string, text: string]> = {
  households: ['WGs auf dem Server', 'Ist die Grenze erreicht, kann niemand mehr eine WG erstellen (LIMIT_HOUSEHOLDS_TOTAL).'],
  receipts: [
    'Speicherplatz für Belegfotos',
    'Das betrifft mindestens eine WG. Ist die Grenze erreicht, kann sie keine Fotos mehr hochladen (LIMIT_RECEIPT_MB_PER_HOUSEHOLD).',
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
