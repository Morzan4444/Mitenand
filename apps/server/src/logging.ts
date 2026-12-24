import type { FastifyRequest } from 'fastify'

/** Whoever knows the code of an invite can join, so it must not end up in a log file. */
function withoutInviteCode(url: string): string {
  // The router accepts escaped letters as well, for example "/%69nvites/".
  const path = /%(?!2f)[0-7][0-9a-f]/i.test(url) ? url.replace(/%(?!2f)[0-7][0-9a-f]/gi, decodeURIComponent) : url
  return path.replace(/(\/(?:api\/v1\/invites|invite)\/)[^/?#]+/gi, '$1***')
}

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
