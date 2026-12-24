import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify'
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod'

/** An expected failure that is reported to the client as is. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

export const errorBody = (code: string, message: string) => ({ error: { code, message } })

// Errors raised by Fastify and its plugins before a handler runs.
const clientErrors: Record<number, [code: string, message: string]> = {
  413: ['PAYLOAD_TOO_LARGE', 'Die Anfrage ist zu gross.'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'Dieses Format wird nicht unterstützt.'],
  429: ['TOO_MANY_REQUESTS', 'Zu viele Anfragen. Bitte später erneut versuchen.'],
}

export function errorHandler(error: FastifyError, req: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError) {
    if (error.statusCode >= 500) req.log.error(error)
    return reply.status(error.statusCode).send(errorBody(error.code, error.message))
  }
  if (hasZodFastifySchemaValidationErrors(error)) {
    const fields = error.validation.map((v) => v.instancePath.slice(1) || error.validationContext)
    return reply.status(400).send(errorBody('VALIDATION_ERROR', `Ungültige Eingabe: ${fields.join(', ')}`))
  }
  const status = error.statusCode
  if (status && status >= 400 && status < 500) {
    const [code, message] = clientErrors[status] ?? ['BAD_REQUEST', 'Ungültige Anfrage.']
    return reply.status(status).send(errorBody(code, message))
  }
  req.log.error(error)
  return reply.status(500).send(errorBody('INTERNAL_ERROR', 'Ein unerwarteter Fehler ist aufgetreten.'))
}
