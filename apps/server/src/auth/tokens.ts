import { createHash, randomBytes } from 'node:crypto'

export const createToken = () => randomBytes(32).toString('base64url')

/** Tokens are random enough that a fast hash suffices. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
