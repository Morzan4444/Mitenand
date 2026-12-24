import type { FastifyRequest } from 'fastify'

// Letters, digits, "-" and "_" may be escaped, for example in "/%69nvites/". Everything that
// separates the parts of an address stays as it is.
const ESCAPED = /%(?:[46][1-9a-f]|[57][0-9a]|3\d|2d|5f)/gi
const INVITE_CODE = /(\/(?:api\/v1\/invites|invite)\/|[?&]invite=)[^/?&#]+/gi

/** Whoever knows the code of an invite can join, so it must not end up in a log file. */
const withoutInviteCode = (url: string) =>
  url.replace(ESCAPED, (escaped) => decodeURIComponent(escaped)).replace(INVITE_CODE, '$1***')

export const loggerOptions = {
  serializers: {
    req: (req: FastifyRequest) => ({
      method: req.method,
      url: withoutInviteCode(req.url),
      host: req.host,
      remoteAddress: req.ip,
      remotePort: req.socket.remotePort,
    }),
  },
}
