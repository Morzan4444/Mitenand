import { MAX_AMOUNT } from './split.ts'

// Whole francs, either plain or with apostrophes between groups of three, then optional decimals.
const AMOUNT = /^(\d+|[1-9]\d{0,2}(?:['’]\d{3})+)(?:[.,](\d{1,2}))?$/

/** Reads user input as cents; null if it is not an unambiguous amount within the limits. */
export function parseAmount(input: string): number | null {
  const match = AMOUNT.exec(input.trim())
  if (!match) return null
  const [, whole = '', decimals = ''] = match
  const cents = Number(whole.replace(/['’]/g, '')) * 100 + Number(decimals.padEnd(2, '0'))
  return cents > 0 && cents <= MAX_AMOUNT ? cents : null
}

/** Swiss notation, e.g. "CHF -1’234.50". Built by hand to be identical in every runtime. */
export function formatAmount(cents: number, currency: string): string {
  const digits = String(Math.abs(cents)).padStart(3, '0')
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, '’')
  return `${currency} ${cents < 0 ? '-' : ''}${whole}.${digits.slice(-2)}`
}
