import { hash, verify } from '@node-rs/argon2'
import { createToken } from './tokens.js'

// The defaults of @node-rs/argon2 are Argon2id with 19 MiB, 2 passes and 1 thread, as OWASP recommends.

// Keyboards encode characters such as "ü" differently.
const normalize = (password: string) => password.normalize('NFKC')

export const hashPassword = (password: string) => hash(normalize(password))

const dummyHash = hashPassword(createToken())

/** Takes equally long when there is no user and therefore no hash. */
export async function verifyPassword(passwordHash: string | undefined, password: string): Promise<boolean> {
  const matches = await verify(passwordHash ?? (await dummyHash), normalize(password))
  return matches && passwordHash !== undefined
}
