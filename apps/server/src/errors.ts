import { MoneyError } from '@wg-app/money'
import { DrizzleQueryError } from 'drizzle-orm'
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod'

/** An expected failure that is reported to the client as is. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    options?: ErrorOptions,
    /** Further fields of the answer, for whoever may see them. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message, options)
  }
}

export const errorBody = (code: string, message: string, details?: Record<string, unknown>) => ({
  error: { ...details, code, message },
})

/** Also used where somebody must not learn that a thing exists. */
export const notFound = () => new AppError(404, 'NOT_FOUND', 'Nicht gefunden.')

/** Nobody can see what is wrong with such a text, so it has a code of its own. */
export const unreadableText = () => {
  const message = 'Der Text braucht ein sichtbares Zeichen und darf keine unsichtbaren Steuerzeichen enthalten.'
  return new AppError(400, 'UNREADABLE_TEXT', message)
}

export function sendNotFound(reply: FastifyReply) {
  const { statusCode, code, message } = notFound()
  return reply.status(statusCode).send(errorBody(code, message))
}

/**
 * Errors from the database repeat the values of the query, among them password hashes and mails
 * with tokens. This keeps what helps to find the cause and leaves those values out.
 */
export function loggable(error: unknown): unknown {
  if (error instanceof DrizzleQueryError) {
    const { name, message, code, table, constraint } = (error.cause ?? {}) as Partial<pg.DatabaseError>
    // Class 22 (invalid data) quotes the offending value in the message itself.
    const reason = code?.startsWith('22') ? name : message
    const safe = { code, table, constraint, query: error.query }
    return Object.assign(new Error(`Database query failed: ${reason ?? 'unknown reason'}`), safe)
  }
  if (error instanceof AppError && error.cause) {
    const { statusCode, code, message } = error
    return new AppError(statusCode, code, message, { cause: loggable(error.cause) })
  }
  return error
}

/** Timeout of a lock or of a statement, and deadlock. PostgreSQL then undoes the whole transaction. */
const BUSY_CODES = ['55P03', '57014', '40P01']

/** The database had no time for the request, which can simply be repeated. */
function isBusy(error: Error): boolean {
  const { code, message } = ((error instanceof DrizzleQueryError && error.cause) || error) as Partial<pg.DatabaseError>
  // The pool has no code for "no connection became free in time".
  return BUSY_CODES.includes(code ?? '') || message === 'timeout exceeded when trying to connect'
}

// Errors raised by Fastify and its plugins before a handler runs.
const clientErrors: Record<number, [code: string, message: string]> = {
  413: ['PAYLOAD_TOO_LARGE', 'Die Anfrage ist zu gross.'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'Dieses Format wird nicht unterstützt.'],
  429: ['TOO_MANY_REQUESTS', 'Zu viele Anfragen. Bitte später erneut versuchen.'],
}

export function errorHandler(error: FastifyError | MoneyError, req: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError) {
    if (error.statusCode >= 500) req.log.error(loggable(error))
    return reply.status(error.statusCode).send(errorBody(error.code, error.message, error.details))
  }
  // Balances that do not add up are no mistake of the client and end as an unexpected error.
  if (error instanceof MoneyError && error.code !== 'UNBALANCED') {
    return reply.status(400).send(errorBody(error.code, error.message))
  }
  if (hasZodFastifySchemaValidationErrors(error)) {
    // Nothing can exist under a malformed id.
    if (error.validationContext === 'params') return sendNotFound(reply)
    const { code, message } = unreadableText()
    // The rule for texts names this code as its message, see validation.ts.
    if (error.validation.every((issue) => issue.message === code)) return reply.status(400).send(errorBody(code, message))
    const fields = error.validation.map((v) => v.instancePath.slice(1) || error.validationContext)
    return reply.status(400).send(errorBody('VALIDATION_ERROR', `Ungültige Eingabe: ${fields.join(', ')}`))
  }
  const status = 'statusCode' in error ? error.statusCode : undefined
  if (status && status >= 400 && status < 500) {
    const [code, message] = clientErrors[status] ?? ['BAD_REQUEST', 'Ungültige Anfrage.']
    return reply.status(status).send(errorBody(code, message))
  }
  if (isBusy(error)) {
    req.log.warn(loggable(error))
    const message = 'Der Server ist gerade ausgelastet. Bitte gleich nochmals versuchen.'
    return reply.status(503).header('retry-after', 2).send(errorBody('SERVER_BUSY', message))
  }
  req.log.error(loggable(error))
  return reply.status(500).send(errorBody('INTERNAL_ERROR', 'Ein unerwarteter Fehler ist aufgetreten.'))
}
