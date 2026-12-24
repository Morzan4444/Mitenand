import createClient from 'openapi-fetch'
import type { paths } from './schema'

/** Use together with `call`: `call(client.GET('/api/v1/me'))`. */
export const client = createClient<paths>()

/** A failed request. `code` is the one from the server, or NETWORK_ERROR if there was no answer. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

export const hasCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code

/** The data of a successful request; throws an ApiError otherwise. */
export async function call<T>(request: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  let result
  try {
    result = await request
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR')
  }
  const { data, error, response } = result
  if (!response.ok) throw new ApiError(response.status, codeOf(error))
  return data as T
}

/** A proxy in front of the server may answer with something else than our error format. */
function codeOf(body: unknown): string {
  const code = (body as { error?: { code?: unknown } } | undefined)?.error?.code
  return typeof code === 'string' ? code : 'UNKNOWN'
}
