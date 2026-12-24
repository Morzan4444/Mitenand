import { z } from 'zod'

/** The name of a person or a household. */
export const displayName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^\P{Cc}+$/u)

/** A day as YYYY-MM-DD. The lower limit keeps out typing errors and the year 0, which PostgreSQL rejects. */
export const calendarDay = z.iso.date().refine((day) => day >= '1900-01-01')
