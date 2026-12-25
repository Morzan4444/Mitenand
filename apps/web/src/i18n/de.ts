import { formatAmount } from '@wg-app/money'
import { accountTexts } from './texts/account'
import { commonTexts } from './texts/common'
import { errorsTexts } from './texts/errors'
import { exitsTexts } from './texts/exits'
import { householdTexts } from './texts/household'
import { listsTexts } from './texts/lists'
import { moneyTexts } from './texts/money'

/** All texts of the app, one file per feature in texts/. Swiss spelling: never "ß". Placeholders are written as {name}. */
export const de = {
  ...commonTexts,
  ...accountTexts,
  ...householdTexts,
  ...moneyTexts,
  ...listsTexts,
  ...exitsTexts,
  ...errorsTexts,
} as const

export type TextKey = keyof typeof de

export function t(key: TextKey, values: Record<string, string> = {}): string {
  return de[key].replace(/\{(\w+)\}/g, (placeholder, name: string) => values[name] ?? placeholder)
}

/** "CHF 1’234.50", never broken after the currency. */
export const formatMoney = (cents: number, currency: string) => formatAmount(cents, currency).replace(' ', '\u00a0')

const number = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 1 })
export const formatNumber = (value: number) => number.format(value).replaceAll("'", '’')
export function formatBytes(bytes: number): string {
  const megabytes = bytes / 1024 / 1024
  return megabytes < 1024 ? `${formatNumber(megabytes)}\u00a0MB` : `${formatNumber(megabytes / 1024)}\u00a0GB`
}

export const hasErrorText = (code: string) => Object.hasOwn(de, `error.${code}`)

/** The text for an error code of the server. Codes without a text get a general one. */
export function errorText(code: string): string {
  return hasErrorText(code) ? t(`error.${code}` as TextKey) : t('error.fallback')
}

const longDate = new Intl.DateTimeFormat('de-CH', { dateStyle: 'long', timeZone: 'UTC' })

/** "2026-12-24" as "24. Dezember 2026". */
export const formatDay = (day: string) => longDate.format(new Date(`${day}T00:00:00Z`))

/** A moment in the time zone of the household, as "24. Dezember 2026 um 09:45". */
export const formatMoment = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('de-CH', { dateStyle: 'long', timeStyle: 'short', timeZone }).format(new Date(iso))
