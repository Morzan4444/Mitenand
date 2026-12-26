import createClient from 'openapi-fetch'
import type { paths } from './schema'

/** Use together with `call`: `call(client.GET('/api/v1/me'))`. */
export const client = createClient<paths>()

// All windows share the session cookie. Every write says whose screen it comes from, so that the
// server can refuse it with OTHER_USER if somebody else has signed in since.
let shownUser: string | null = null

/** Null while nobody is signed in. */
export const showUser = (id: string | null) => void (shownUser = id)
export const actingUser = (): Record<string, string> => (shownUser === null ? {} : { 'x-acting-user': shownUser })

client.use({
  onRequest({ request }) {
    if (request.method === 'GET') return
    for (const [name, value] of Object.entries(actingUser())) {
      // What waited for a connection says itself whose it is.
      if (!request.headers.has(name)) request.headers.set(name, value)
    }
  },
})

/** A failed request. `code` is the one from the server, or NETWORK_ERROR if there was no answer. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** What the server adds to some codes, for example the entries concerned. */
    readonly details?: object,
  ) {
    super(code)
  }
}

export const hasCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code

/**
 * There was no answer, or one that says nothing about what was asked for: the server is not running
 * properly or wants to be asked later. Without a code of ours, the answer comes from something in
 * between, for example a proxy while the server restarts.
 */
export const isUnreachable = (error: unknown) =>
  error instanceof ApiError &&
  (['NETWORK_ERROR', 'UNKNOWN'].includes(error.code) || error.status >= 500 || [408, 429].includes(error.status))

/** The data of a successful request; throws an ApiError otherwise. */
export async function call<T>(request: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  let result
  try {
    result = await request
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR')
  }
  const { data, error, response } = result
  if (!response.ok) throw errorFrom(response.status, error)
  return data as T
}

/** A proxy in front of the server may answer with something else than our error format. */
export function errorFrom(status: number, body: unknown): ApiError {
  const { code, message: _, ...details } = (body as { error?: Record<string, unknown> } | null | undefined)?.error ?? {}
  if (typeof code !== 'string') return new ApiError(status, 'UNKNOWN')
  return Object.keys(details).length > 0 ? new ApiError(status, code, details) : new ApiError(status, code)
}

/** For things that this device creates; repeating a request with the same id does nothing twice. */
export function newId(): string {
  // Missing without HTTPS, for example on a home server in the local network.
  if ('randomUUID' in crypto) return crypto.randomUUID()
  const bytes = (crypto as Crypto).getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}
