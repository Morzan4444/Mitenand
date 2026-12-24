import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { FastifyRequest } from 'fastify'
import { AppError } from '../errors.js'

export const MAX_FILE_BYTES = 10 * 1024 * 1024
/** Leaves room for the boundaries and headers of the form. */
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 64 * 1024

/** Streams the one file of a form to `path`, so that slow or many uploads take no memory. */
export async function receiveFile(req: FastifyRequest, path: string): Promise<void> {
  if (!req.isMultipart()) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Das Foto muss als Formular gesendet werden.')
  }
  if (Number(req.headers['content-length']) > MAX_REQUEST_BYTES) throw tooLarge()

  const upload = req.file({ limits: { files: 1, fields: 1, fileSize: MAX_FILE_BYTES }, throwFileSizeLimit: false })
  // A request that does not announce its length could go on forever outside of the file as well.
  let received = 0
  req.raw.on('data', (chunk: Buffer) => {
    received += chunk.length
    if (received > MAX_REQUEST_BYTES) req.raw.destroy()
  })
  const part = await upload
  if (!part) throw new AppError(400, 'FILE_MISSING', 'Es wurde kein Foto gesendet.')
  await pipeline(part.file, createWriteStream(path, { flags: 'wx', mode: 0o600 }))
  if (part.file.truncated) throw tooLarge()
}

const tooLarge = () => new AppError(413, 'PAYLOAD_TOO_LARGE', 'Das Foto ist grösser als 10 MB.')
