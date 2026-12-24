import { existsSync } from 'node:fs'
import { join } from 'node:path'
import fastifyStatic from '@fastify/static'
import type { FastifyInstance } from 'fastify'

/**
 * Serves the built web app. It does its own routing, so every other page address gets index.html;
 * unknown addresses under /api and /assets stay a 404. Without a build, only the API runs.
 */
export async function serveWebApp(app: FastifyInstance, dir: string): Promise<void> {
  if (!existsSync(join(dir, 'index.html'))) {
    app.log.warn(`No web app found in ${dir}`)
    return
  }
  await app.register(fastifyStatic, {
    root: dir,
    // One route per file found at start, which leaves "/*" to the fallback below.
    wildcard: false,
    cacheControl: false,
    setHeaders: (reply, path) => {
      // The names of these files contain a hash of their content.
      const immutable = path.startsWith(join(dir, 'assets/'))
      reply.header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
    },
  })
  app.get('/*', { schema: { hide: true } }, (req, reply) => {
    if (/^\/(api|assets)(\/|\?|$)/.test(req.url)) return reply.callNotFound()
    return reply.sendFile('index.html')
  })
}
