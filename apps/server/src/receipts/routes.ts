import type { ReadStream } from 'node:fs'
import multipart from '@fastify/multipart'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { AppError, notFound } from '../errors.js'
import { withHousehold } from '../households/access.js'
import { addReceipt, deleteReceipt, getReceipt } from './service.js'
import { readPhoto } from './store.js'
import { receiveFile } from './upload.js'

// PostgreSQL returns ids in lower case; they must be comparable with those from requests.
const id = z.uuid().toLowerCase()
const receipt = z.object({ id: z.uuid(), entryId: z.uuid(), createdBy: z.uuid(), createdAt: z.date() })
const ofHousehold = z.object({ hid: z.uuid() })
const ofReceipt = ofHousehold.extend({ rid: id })

/** Routes under /households/:hid, registered in households/scope.ts. */
export const receiptRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app
  // Registered here, so that no other route accepts forms.
  await app.register(multipart)

  app.post(
    '/entries/:id/receipts',
    {
      schema: {
        description: 'Formular (multipart/form-data) mit einer Datei: JPEG, PNG oder WebP, höchstens 10 MB',
        params: ofHousehold.extend({ id }),
        // Not a field of the form, so that it is known before the body is read.
        querystring: z.object({ id: id.describe('Vom Client gewählt; eine Wiederholung legt kein zweites Foto an') }),
        response: { 200: receipt.describe('Bereits vorhanden'), 201: receipt },
      },
    },
    async (req, reply) => {
      const target = { id: req.query.id, entryId: req.params.id }
      try {
        const receive = (path: string) => receiveFile(reply, path)
        const result = await addReceipt(deps, req.household, target, receive, req.outsideOfSlot)
        return reply.status(result.created ? 201 : 200).send(result.receipt)
      } catch (error) {
        // Server errors are logged by the error handler.
        if (error instanceof AppError && error.statusCode < 500 && error.cause) req.log.info(error)
        throw error
      }
    },
  )

  app.get(
    '/receipts/:rid',
    {
      schema: {
        params: ofReceipt,
        response: {
          200: z.custom<ReadStream>().describe('Das Foto als WebP'),
          304: z.undefined().describe('Unverändert, siehe If-None-Match'),
        },
      },
    },
    async (req, reply) => {
      const found = await withHousehold(deps, req.household, (tx) => getReceipt(tx, req.params.rid))
      // The browser of a member may keep the photo, but has to ask every time whether it may still show it.
      const etag = `"${found.fileId}"`
      const caching = { etag, 'cache-control': 'private, no-cache' }
      if (req.headers['if-none-match']?.includes(etag)) return reply.headers(caching).status(304).send()
      const photo = await readPhoto(deps, found)
      if (!photo) {
        req.log.error({ fileId: found.fileId }, 'The file of a receipt is missing')
        throw notFound()
      }
      return reply
        .headers({
          ...caching,
          'content-type': 'image/webp',
          'content-length': found.bytes,
          'content-disposition': 'inline',
        })
        .send(photo)
    },
  )

  app.delete(
    '/receipts/:rid',
    { schema: { params: ofReceipt, response: { 204: z.undefined().describe('Foto löschen') } } },
    async (req, reply) => {
      await deleteReceipt(deps, req.household, req.params.rid)
      return reply.status(204).send()
    },
  )
}
