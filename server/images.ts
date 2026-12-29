import sharp from 'sharp'
import type { ImageMime, MediaKind } from '../shared/media.ts'
import { HttpError } from './errors.ts'

const formats = {
  'image/gif': 'gif', 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'heif',
}

// Only send known raster formats to the decoder. Never trust the name or browser MIME.
export function imageType(data: Buffer): ImageMime | undefined {
  if (/^GIF8[79]a/.test(data.toString('latin1', 0, 6))) return 'image/gif'
  if (data.toString('hex', 0, 3) === 'ffd8ff') return 'image/jpeg'
  if (data.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (data.toString('latin1', 4, 12) === 'ftypavif') return 'image/avif'
}

// A GIF trailer ends the block stream, but phones may append metadata after it.
// Check block boundaries before decoding. Never truncate a user's original bytes.
function hasCompleteStream(data: Buffer) {
  if (data.length < 14 || !['GIF87a', 'GIF89a'].includes(data.toString('latin1', 0, 6))) return false
  const colorTable = (packed: number) => packed & 0x80 ? 3 * (2 << (packed & 7)) : 0
  let position = 13 + colorTable(data[10]!)
  let frames = 0
  while (position < data.length) {
    const type = data[position++]
    if (type === 0x3b) return frames > 0
    if (type === 0x21) {
      position++ // Extension label
    } else if (type === 0x2c && position + 10 <= data.length) {
      frames++
      position += 9 + colorTable(data[position + 8]!) + 1 // Descriptor, local palette and LZW code size
    } else {
      return false
    }
    while (position < data.length) {
      const length = data[position++]!
      if (!length) break
      position += length
    }
  }
  return false
}

// The PNG decoder exposes the poster only. Read standard APNG timing chunks so
// animated PNGs obey the same frame budget and pause controls as GIF and WebP.
function pngAnimation(data: Buffer) {
  let frames = 0
  let declared = 0
  let duration = 0
  for (let pos = 8; pos + 12 <= data.length;) {
    const length = data.readUInt32BE(pos)
    if (pos + length + 12 > data.length) break
    const type = data.toString('latin1', pos + 4, pos + 8)
    if (type === 'acTL' && length === 8) declared = data.readUInt32BE(pos + 8)
    if (type === 'fcTL' && length === 26) {
      frames++
      duration += 1000 * data.readUInt16BE(pos + 28) / (data.readUInt16BE(pos + 30) || 100)
    }
    if (type === 'IEND' && length === 0 && declared === frames) {
      return { frames: frames || 1, duration: Math.round(duration) }
    }
    pos += length + 12
  }
  throw new Error('Incomplete PNG')
}

export async function analyze(data: Buffer) {
  const mimeType = imageType(data)
  if (!mimeType) throw new HttpError(422, 'unsupported_media', 'Выберите GIF, JPEG, PNG, WebP или AVIF.')
  const invalid = () => mimeType === 'image/gif'
    ? new HttpError(422, 'invalid_gif', 'Не удалось прочитать GIF. Проверьте формат и целостность файла.')
    : new HttpError(422, 'invalid_image', 'Не удалось прочитать изображение. Проверьте целостность файла.')
  try {
    if (mimeType === 'image/gif' && !hasCompleteStream(data)) throw invalid()
    if (mimeType === 'image/webp' && data.readUInt32LE(4) + 8 > data.length) throw invalid()
    const png = mimeType === 'image/png' ? pngAnimation(data) : undefined
    const image = sharp(data, { limitInputPixels: 64_000_000, failOn: 'warning' })
    const meta = await image.metadata()
    const { width, height } = meta.autoOrient
    if (meta.format !== formats[mimeType] || !width || !height) throw invalid()
    if (mimeType === 'image/avif' && meta.compression !== 'av1') throw invalid()
    const frames = png?.frames ?? meta.pages ?? 1
    const limited = mimeType === 'image/gif' || frames > 1
    const maxSide = limited ? 8192 : 16384
    if (width > maxSide || height > maxSide || (limited && width * height > 24_000_000) ||
        frames > 1500 || width * height * frames > 200_000_000) {
      throw new HttpError(422, 'too_many_pixels', 'Слишком большое разрешение или слишком много кадров.')
    }
    const preview = await image.autoOrient().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).toBuffer()
    const duration = png?.duration ?? meta.delay?.reduce((sum, ms) => sum + ms, 0)
    const durationMs = frames === 1 ? 0 : duration || frames * 100
    // An opaque RGBA photo can have an alpha channel. The WebP encoder drops it
    // if every pixel is opaque, so check the small preview before suggesting a sticker.
    let kind: MediaKind = 'image'
    if (mimeType === 'image/gif') kind = 'gif'
    else if (meta.hasAlpha && (await sharp(preview).metadata()).hasAlpha) kind = 'sticker'
    else if (durationMs > 0) kind = 'gif'
    return { mimeType, kind, width, height, durationMs, preview }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw invalid()
  }
}
