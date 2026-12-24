import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { FastifyReply } from 'fastify'
import { AppError } from '../errors.js'

const MAX_FILE_BYTES = 10 * 1024 * 1024
/** Leaves room for the boundaries and headers of the form. */
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 64 * 1024
/** For the whole upload, so that nobody can keep a place occupied by sending slowly. Tests shorten it. */
export const uploadDeadline = { ms: 3 * 60_000 }

/** Streams the one file of a form to `path`, so that slow or many uploads take no memory. */
export async function receiveFile(reply: FastifyReply, path: string): Promise<void> {
  const req = reply.request
  if (!req.isMultipart()) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Das Foto muss als Formular gesendet werden.')
  }
  if (Number(req.headers['content-length']) > MAX_REQUEST_BYTES) throw tooLarge()
  // The plugin only notices a connection that closes after the call of req.file(). There is no
  // await between this check and that call, so no abort can slip through.
  if (req.raw.destroyed) throw new AppError(400, 'BAD_REQUEST', 'Die Übertragung wurde abgebrochen.')

  const deadline = AbortSignal.timeout(uploadDeadline.ms)
  const expired = new Promise<never>((_, reject) => {
    deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
  })
  const upload = req.file({ limits: { files: 1, fields: 1, fileSize: MAX_FILE_BYTES }, throwFileSizeLimit: false })
  // A request that does not announce its length could go on forever outside of the file as well.
  let received = 0
  req.raw.on('data', (chunk: Buffer) => {
    received += chunk.length
    if (received > MAX_REQUEST_BYTES) req.raw.destroy()
  })
  try {
    const part = await Promise.race([upload, expired])
    if (!part) throw new AppError(400, 'FILE_MISSING', 'Es wurde kein Foto gesendet.')
    await pipeline(part.file, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal: deadline })
    if (part.file.truncated) throw tooLarge()
  } catch (error) {
    if (!deadline.aborted) throw error
    // Closes the connection after the answer instead of waiting for the rest.
    reply.header('connection', 'close')
    throw new AppError(408, 'UPLOAD_TIMEOUT', 'Das Hochladen hat zu lange gedauert. Bitte erneut versuchen.')
  }
}

const tooLarge = () => new AppError(413, 'PAYLOAD_TOO_LARGE', 'Das Foto ist grösser als 10 MB.')
