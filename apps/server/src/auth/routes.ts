import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { clearBrowserCache } from '../headers.js'
import { displayName } from '../validation.js'
import { login, register, renameUser, requestReset, resetPassword, verifyEmail } from './service.js'
import { endSession, requireUser } from './sessions.js'

const email = z.string().trim().toLowerCase().pipe(z.email().max(254))
// The upper limit bounds the cost of hashing.
const newPassword = z.string().min(10).max(200)
const enteredPassword = z.string().min(1).max(200)
const token = z.string().min(1).max(100)

const user = z.object({ id: z.uuid(), email: z.string(), name: z.string() })
const empty = z.undefined()

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.post(
    '/auth/register',
    {
      schema: {
        body: z.object({
          email,
          name: displayName,
          password: newPassword,
          inviteCode: z.string().regex(/^[\w-]{1,100}$/).optional(),
        }),
        response: { 202: empty.describe('Mail unterwegs, unabhängig davon, ob die Adresse bekannt ist') },
      },
    },
    async (req, reply) => {
      await register(deps, req.body, req.ip)
      return reply.status(202).send()
    },
  )

  app.post(
    '/auth/verify',
    { schema: { body: z.object({ token, password: enteredPassword }), response: { 200: user } } },
    async (req) => {
      const result = await verifyEmail(deps, req.body, req.ip)
      req.setSessionCookie(result.session)
      return result.user
    },
  )

  app.post(
    '/auth/login',
    { schema: { body: z.object({ email, password: enteredPassword }), response: { 200: user } } },
    async (req) => {
      const result = await login(deps, req.body, req.ip)
      req.setSessionCookie(result.session)
      return result.user
    },
  )

  app.post(
    '/auth/logout',
    { schema: { response: { 204: empty.describe('Abgemeldet') } } },
    async (req, reply) => {
      await endSession(req)
      clearBrowserCache(reply)
      return reply.status(204).send()
    },
  )

  app.post(
    '/auth/forgot',
    {
      schema: {
        body: z.object({ email }),
        response: { 202: empty.describe('Mail unterwegs, falls die Adresse bekannt ist') },
      },
    },
    async (req, reply) => {
      await requestReset(deps, req.body.email, req.ip)
      return reply.status(202).send()
    },
  )

  app.post(
    '/auth/reset',
    {
      schema: {
        body: z.object({ token, password: newPassword }),
        response: { 204: empty.describe('Passwort geändert, alle Sitzungen beendet') },
      },
    },
    async (req, reply) => {
      await resetPassword(deps, req.body)
      return reply.status(204).send()
    },
  )

  app.get('/me', { schema: { response: { 200: user } } }, async (req) => requireUser(req))

  app.patch('/me', { schema: { body: z.object({ name: displayName }), response: { 200: user } } }, async (req) => {
    const { id } = await requireUser(req)
    return renameUser(deps, id, req.body.name)
  })
}
