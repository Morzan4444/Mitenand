import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Config } from './config.js'

/** Everything comes from this server; `blob:` is for the preview of a chosen photo. */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')
const YEAR = 365 * 24 * 60 * 60

export const usesHttps = ({ PUBLIC_URL }: Pick<Config, 'PUBLIC_URL'>) => new URL(PUBLIC_URL).protocol === 'https:'

/** Sets the headers that every answer has. Register it on the root, so that it also covers the web app. */
export function registerHeaders(app: FastifyInstance): void {
  app.addHook('onSend', async (_req, reply) => setHeaders(app.deps.config, reply))
}

/** Only called directly for answers that Fastify gives outside of all hooks. */
export function setHeaders(config: Config, reply: FastifyReply): void {
  reply.headers({
    'content-security-policy': CONTENT_SECURITY_POLICY,
    'x-content-type-options': 'nosniff',
    // Invite codes are part of the address.
    'referrer-policy': 'same-origin',
    ...(usesHttps(config) && { 'strict-transport-security': `max-age=${YEAR}` }),
  })
  // Most answers are private. Whatever may be kept says so itself.
  if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store')
}

/** For the end of a session: photos may still be in the cache of the browser. */
export const clearBrowserCache = (reply: FastifyReply) => reply.header('clear-site-data', '"cache"')
