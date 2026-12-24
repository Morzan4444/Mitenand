import { access, constants } from 'node:fs/promises'
import sharp from 'sharp'
import { AppError } from '../errors.js'
import { createTurns } from './turns.js'

/** Enough for the 8160 x 6144 pixels of current phones. */
const MAX_PIXELS = 51_000_000
/** As much as 51 megapixels with 8 bits and transparency; with 16 bits, fewer pixels fit. */
const MAX_DECODED_BYTES = MAX_PIXELS * 4
const MAX_SIDE = 2000
/**
 * One picture at a time: the largest allowed ones, interlaced PNG and progressive JPEG, let the
 * whole server grow to about 770 MB, and every further one in parallel would add to that. The
 * memory limit in compose.yaml leaves room for one.
 */
const takeTurns = createTurns()

// Uploads are hostile: of all the decoders in libvips, only these three may ever see them.
sharp.block({ operation: ['VipsForeignLoad'] })
sharp.unblock({ operation: ['VipsForeignLoadJpeg', 'VipsForeignLoadPng', 'VipsForeignLoadWebp'] })
// Every file is read once, so a cache would only hold on to memory.
sharp.cache(false)

/**
 * Turns a JPEG, PNG or WebP into an upright WebP of limited size. What it is follows from its
 * content. Metadata such as the location is dropped, and only the first frame is kept.
 */
export function convertImage(path: string, userId: string): Promise<Buffer> {
  return takeTurns(userId, async () => {
    // libvips would call a file it may not read an unsupported format.
    await access(path, constants.R_OK)
    // Reads the header only, so the size is known before any pixel is decoded.
    const header = await sharp(path, { limitInputPixels: false }).metadata().catch(explain)
    const pixels = header.width * header.height
    const bytesPerPixel = header.channels * (header.depth === 'uchar' ? 1 : 2)
    if (pixels > MAX_PIXELS || pixels * bytesPerPixel > MAX_DECODED_BYTES) {
      const message = 'Das Bild hat zu viele Pixel. Möglich sind 51 Megapixel, mit 16 Bit pro Farbe weniger.'
      throw new AppError(400, 'IMAGE_TOO_LARGE', message)
    }
    return sharp(path, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .autoOrient()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 75 })
      .timeout({ seconds: 30 })
      .toBuffer()
      .catch(explain)
  })
}

// libvips has no error codes. Its decoders begin their messages like this; for a damaged interlaced
// PNG it gives no reason at all.
const DECODING_FAILED =
  /^(Input file contains unsupported image format|Input file has corrupt header|VipsJpeg:|vipspng:|webp2vips:|Unknown error)/

/** Tells pictures that cannot be read from failures of the server, which stay unexpected errors. */
function explain(cause: Error): never {
  if (cause.message.startsWith('timeout:')) {
    const message = 'Die Umwandlung des Bildes hat zu lange gedauert. Bitte später erneut versuchen.'
    throw new AppError(503, 'CONVERSION_TIMEOUT', message, { cause })
  }
  if (DECODING_FAILED.test(cause.message) && !/memory/i.test(cause.message)) {
    const message = 'Dieses Bild kann nicht gelesen werden. Möglich sind JPEG, PNG und WebP.'
    throw new AppError(415, 'UNSUPPORTED_IMAGE', message, { cause })
  }
  throw cause
}
