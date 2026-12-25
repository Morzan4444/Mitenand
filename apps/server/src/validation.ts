import { z } from 'zod'
import { unreadableText } from './errors.js'

/** Reverse the direction of the text around them, or start a new line where nobody expects one. */
const MISLEADING = /[\p{Bidi_Control}\p{Zl}\p{Zp}]/u
/** U+2800 is an empty pattern in braille; the ignorable ones include letters without any shape. */
const VISIBLE = /(?![\p{Default_Ignorable_Code_Point}\u2800])[\p{L}\p{N}\p{P}\p{S}]/u

/**
 * The text shows what it says. Joiners stay allowed, because emoji and some languages need them. An
 * empty text is fine here; whether there has to be one is another question.
 */
const isReadable = (text: string) => !MISLEADING.test(text) && (text === '' || VISIBLE.test(text))

/** For a text that may be an old one, and must only follow the rules if it is new. */
export function assertReadable(text: string): void {
  if (!isReadable(text)) throw unreadableText()
}

/** Neither control characters nor half surrogate pairs, which PostgreSQL cannot store. */
export const storableText = z
  .string()
  .trim()
  .max(200)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u)
export const readableText = storableText.refine(isReadable, unreadableText().code)

/** Like `readableText`, for several lines. */
export const multilineText = z
  .string()
  .overwrite((text) => text.replaceAll('\r\n', '\n'))
  .trim()
  .max(2000)
  .regex(/^(?:[^\p{Cc}\p{Cs}]|\n)*$/u)
  .refine(isReadable, unreadableText().code)

/** The name of a person or a household. */
export const displayName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u)
  .refine(isReadable, unreadableText().code)

// PostgreSQL returns ids in lower case; they must be comparable with those from requests.
export const id = z.uuid().toLowerCase()

/** A day as YYYY-MM-DD. The lower limit keeps out typing errors and the year 0, which PostgreSQL rejects. */
export const calendarDay = z.iso.date().refine((day) => day >= '1900-01-01')
