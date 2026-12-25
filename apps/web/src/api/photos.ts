import { actingUser, ApiError, errorFrom } from './client'

/** The limits of the server, see apps/server/src/receipts. */
const MAX_BYTES = 10 * 1024 * 1024
const MAX_SIDE = 2000
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp']
/** Smaller files are sent as they are. */
const SMALL = 1_500_000

/** iPhones convert HEIC photos to JPEG by themselves if only these types are asked for. */
export const PHOTO_TYPES = ACCEPTED.join()

/** Makes a photo ready for the upload: large ones smaller, other formats JPEG if the browser can read them. */
export async function preparePhoto(file: File): Promise<Blob> {
  const accepted = ACCEPTED.includes(file.type)
  if (accepted && file.size <= SMALL) return file
  const smaller = await shrink(file)
  if (smaller && (!accepted || smaller.size < file.size)) return smaller
  if (!accepted) throw new ApiError(0, isHeic(file) ? 'HEIC' : 'UNSUPPORTED_IMAGE')
  if (file.size > MAX_BYTES) throw new ApiError(0, 'PAYLOAD_TOO_LARGE')
  return file
}

const isHeic = ({ name, type }: File) => /hei[cf]/i.test(type) || /\.hei[cf]$/i.test(name)

/** Null if this browser cannot read the picture or lacks the memory for it. */
async function shrink(file: File): Promise<Blob | null> {
  try {
    const picture = await createImageBitmap(file)
    const scale = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(picture.width * scale))
    canvas.height = Math.max(1, Math.round(picture.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return null
    // JPEG has no transparency; without this it would turn black.
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(picture, 0, 0, canvas.width, canvas.height)
    picture.close()
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  } catch {
    return null
  }
}

interface Upload {
  hid: string
  entryId: string
  /** Chosen once per photo, so that a repeated upload adds nothing twice. */
  id: string
  photo: Blob
  onProgress: (percent: number) => void
  signal: AbortSignal
}

/** With XMLHttpRequest, because fetch does not report the progress of an upload. */
export function uploadPhoto({ hid, entryId, id, photo, onProgress, signal }: Upload): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `/api/v1/households/${hid}/entries/${entryId}/receipts?id=${id}`)
    for (const [name, value] of Object.entries(actingUser())) request.setRequestHeader(name, value)
    request.upload.onprogress = ({ loaded, total }) => onProgress(Math.round((loaded / total) * 100))
    signal.addEventListener('abort', () => request.abort())
    request.onabort = () => reject(new ApiError(0, 'ABORTED'))
    request.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR'))
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return resolve()
      const error = errorFrom(request.status, parse(request.responseText))
      // A proxy may have a smaller limit and its own answer.
      reject(error.status === 413 ? new ApiError(413, 'PAYLOAD_TOO_LARGE') : error)
    }
    const form = new FormData()
    form.append('photo', photo, 'photo')
    request.send(form)
  })
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export const photoUrl = (hid: string, id: string) => `/api/v1/households/${hid}/receipts/${id}`
