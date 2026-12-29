import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { HttpError } from './errors.ts'

const run = promisify(execFile)
const frameSize = 512 * 512 * 4
const renderer = fileURLToPath(new URL('./tgs.ts', import.meta.url))
const lottie = fileURLToPath(new URL('../node_modules/lottie.js/', import.meta.url))
const webmInput = [
  '-v', 'error', '-protocol_whitelist', 'file', '-max_alloc', '33554432', '-f', 'matroska', '-max_pixels', '262144',
]

function hasVisiblePixels(pixels: Buffer) {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true
  return false
}

export function createStickerRenderer() {
  let active = false
  return async function render(type: 'tgs' | 'webm', input: string, dir: string, signal: AbortSignal) {
    if (active) throw new HttpError(429, 'sticker_busy', 'Сейчас обрабатывается другой стикер. Повторите чуть позже.')
    active = true
    const output = join(dir, 'frames')
    const options = { signal, timeout: 20_000, killSignal: 'SIGKILL' as const, env: { PATH: process.env.PATH } }
    try {
      // A maximum of 60 RGBA frames. Reject longer animations instead of truncating.
      if (type === 'tgs') {
        await run(process.execPath, [
          '--max-old-space-size=128', '--disallow-code-generation-from-strings', '--disable-proto=throw',
          '--permission', '--allow-fs-read=' + lottie, '--allow-fs-read=' + input, '--allow-fs-write=' + output,
          renderer, input, output,
        ], options)
      } else {
        const { stdout } = await run('ffprobe', [
          ...webmInput, '-select_streams', 'V:0', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', input,
        ], options)
        const video = JSON.parse(stdout).streams?.[0]
        if (video?.codec_name !== 'vp9' || !(video.width > 0 && video.width <= 512 && video.height > 0 && video.height <= 512)) {
          throw new Error('Invalid WebM sticker')
        }
        // libvpx decodes the WebM alpha plane. Keep transparent padding for non-square stickers.
        await run('ffmpeg', [
          ...webmInput, '-nostdin', '-xerror', '-threads', '2', '-filter_threads', '1',
          '-c:v', 'libvpx-vp9', '-i', input, '-map', '0:V:0', '-an', '-sn', '-dn',
          '-vf', 'fps=20:round=up,format=rgba,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0',
          '-threads', '1', '-frames:v', '61', '-f', 'rawvideo', output,
        ], options)
      }
      const frames = (await stat(output)).size / frameSize
      if (frames < 1 || frames > 60 || !Number.isInteger(frames)) throw new Error('Invalid frame count')
      signal.throwIfAborted()
      const pixels = await readFile(output)
      if (!hasVisiblePixels(pixels)) throw new Error('Empty sticker')
      return await sharp(pixels, { raw: { width: 512, height: 512 * frames, channels: 4, pageHeight: 512 } })
        .webp({ quality: 86, loop: 0, delay: Array(frames).fill(50) }).toBuffer()
    } catch (error) {
      if (signal.aborted) throw error
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new HttpError(503, 'converter_missing', 'На сервере не установлен FFmpeg.')
      }
      throw new HttpError(422, 'invalid_sticker', 'Нужен стикер TGS или WebM (VP9) до 3 секунд и 512 × 512 пикселей.')
    } finally {
      active = false
    }
  }
}
