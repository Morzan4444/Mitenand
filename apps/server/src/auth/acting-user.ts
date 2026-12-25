import type { FastifyRequest } from 'fastify'
import { AppError } from '../errors.js'

/**
 * All windows of a browser share the session cookie. The web app therefore says with every write whose
 * screen it comes from, so that nothing happens in the name of somebody who has signed in since.
 * Without the header nothing is checked: other clients have a token of their own.
 */
const HEADER = 'x-acting-user'

export function assertActingUser(req: FastifyRequest, userId: string): void {
  const shown = req.headers[HEADER]
  if (shown !== undefined && shown !== userId) {
    throw new AppError(409, 'OTHER_USER', 'Inzwischen ist hier jemand anderes angemeldet.')
  }
}
