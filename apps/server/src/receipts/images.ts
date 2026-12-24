import sharp from 'sharp'
import { AppError } from '../errors.js'

const MAX_PIXELS = 50_000_000
const MAX_SIDE = 2000
/** The process grows to about 570 MB with pictures of 50 megapixels, and further with each parallel one. */
const MAX_PARALLEL = 1

// Uploads are hostile: of all the decoders in libvips, only these three may ever see them.
sharp.block({ operation: ['VipsForeignLoad'] })
sharp.unblock({ operation: ['VipsForeignLoadJpeg', 'VipsForeignLoadPng', 'VipsForeignLoadWebp'] })
// Every file is read once, so a cache would only hold on to memory.
sharp.cache(false)

/**
 * Turns a JPEG, PNG or WebP into an upright WebP of limited size. What it is follows from its
 * content. Metadata such as the location is dropped, and only the first frame is kept.
 */
export function convertImage(path: string): Promise<Buffer> {
  return withSlot(async () => {
    // Reads the header only, so the size is known before any pixel is decoded.
    const { width, height } = await sharp(path, { limitInputPixels: false }).metadata().catch(unsupported)
    if (width * height > MAX_PIXELS) {
      throw new AppError(400, 'IMAGE_TOO_LARGE', 'Das Bild hat mehr als 50 Megapixel.')
    }
    return sharp(path, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .autoOrient()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 75 })
      .timeout({ seconds: 30 })
      .toBuffer()
      .catch(unsupported)
  })
}

function unsupported(cause: unknown): never {
  const message = 'Dieses Bild kann nicht gelesen werden. Möglich sind JPEG, PNG und WebP.'
  throw new AppError(415, 'UNSUPPORTED_IMAGE', message, { cause })
}

let running = 0
const waiting: (() => void)[] = []

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running < MAX_PARALLEL) running++
  else await new Promise<void>((resolve) => waiting.push(resolve))
  try {
    return await fn()
  } finally {
    // Whoever waits takes over the slot, so the count stays the same.
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}
