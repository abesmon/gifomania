import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Processing } from '../shared/models.ts'
import type { Config } from './config.ts'
import { HttpError } from './errors.ts'

type Report = (progress: Processing) => void
const invalid = () => new HttpError(422, 'invalid_video', 'Не удалось прочитать видео. Проверьте, что это целый MP4 с видеодорожкой.')
const maxPixels = 4096 * 2304

// Force the MP4 demuxer, disable external tracks and network protocols.
// The only input path comes from the private temporary directory.
const inputOptions = [
  '-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file',
  '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-max_pixels', String(maxPixels),
]

function run(binary: 'ffmpeg' | 'ffprobe', args: string[], signal: AbortSignal, onLine?: (line: string) => void) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH }, signal, killSignal: 'SIGKILL',
    })
    let output = ''
    const lines = createInterface({ input: child.stdout })
    lines.on('line', line => {
      if (onLine) onLine(line)
      else output += line
    })
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (signal.aborted) return // Wait for close before removing the temporary files.
      if (error.code === 'ENOENT') reject(new HttpError(503, 'converter_missing', 'На сервере не установлен FFmpeg.'))
      else reject(new HttpError(503, 'converter_unavailable', 'Не удалось запустить конвертацию. Повторите позже.'))
    })
    child.once('close', code => {
      if (signal.aborted) reject(new HttpError(408, 'conversion_timeout', 'Обработка прервана. Попробуйте более короткий ролик.'))
      else if (code !== 0) reject(invalid())
      else resolve(output)
    })
  })
}

async function inspect(input: string, signal: AbortSignal) {
  const json = await run('ffprobe', [
    ...inputOptions, '-select_streams', 'V:0', '-show_entries', 'stream=width,height,duration:format=duration',
    '-of', 'json', input,
  ], signal)
  const info = JSON.parse(json)
  const video = info.streams?.[0]
  const width = Number(video?.width)
  const height = Number(video?.height)
  const duration = Number(video?.duration) || Number(info.format?.duration)
  if (!(width > 0 && height > 0 && duration > 0 && Number.isFinite(duration))) throw invalid()
  if (width > 4096 || height > 4096 || width * height > maxPixels) {
    throw new HttpError(422, 'video_resolution', 'Слишком большое разрешение видео. Уменьшите его до 4K или ниже.')
  }
  return { duration, aspect: Math.max(width, height) / Math.min(width, height) }
}

export function createVideoConverter(config: Config) {
  let active = 0
  const tooLong = () => new HttpError(422, 'video_too_long',
    'Слишком длинное видео. Выберите MP4 до ' + config.maxVideoSeconds + ' сек.')

  return async function convert(input: string, dir: string, disconnected: AbortSignal, report: Report) {
    if (active >= 2) throw new HttpError(429, 'converter_busy', 'Сервер занят конвертацией. Повторите чуть позже.')
    active++
    try {
      const signal = AbortSignal.any([disconnected, AbortSignal.timeout(90_000)])
      const { duration, aspect } = await inspect(input, signal)
      if (duration > config.maxVideoSeconds) throw tooLong()
      const fps = duration > 30 ? 12 : 15
      const frames = Math.ceil(duration * fps)
      const frameLimit = Math.min(1500, config.maxVideoSeconds * fps)
      const output = join(dir, 'result.gif')
      // Adapt the dimensions to the whole clip. If a high-motion GIF is too large,
      // encode it once more at a smaller size instead of keeping a truncated file.
      for (const stage of ['converting', 'optimizing'] as const) {
        const pixels = Math.min(185_000_000, config.maxBytes * (stage === 'converting' ? 4 : 0.7))
        const side = Math.max(128, Math.min(640, Math.floor(Math.sqrt(pixels * Math.min(aspect, 3) / frames))))
        // A palette per frame keeps memory bounded even on long video.
        const edge = 'min(' + side + ',max(iw,ih))'
        const graph = [
          '[0:V:0]setpts=PTS-STARTPTS,fps=' + fps + ':round=up',
          // Use display aspect ratio to preserve rotation and non-square video pixels in a square-pixel GIF.
          "scale=w='max(1,round(min(1,dar)*" + edge + "))':h='max(1,round(min(1,1/dar)*" + edge + "))':flags=lanczos",
          'setsar=1,split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1:dither=bayer:bayer_scale=3[out]',
        ].join(',')
        let encoded = 0
        report({ stage, percent: 0 })
        await run('ffmpeg', [
          '-nostdin', '-xerror', '-threads', '2', '-filter_complex_threads', '1',
          ...inputOptions, '-i', input, '-an', '-sn', '-dn', '-map_metadata', '-1',
          '-filter_complex', graph, '-map', '[out]', '-progress', 'pipe:1', '-stats_period', '0.25',
          '-frames:v', String(frameLimit + 1), '-loop', '0', '-fs', String(config.maxBytes + 1),
          '-f', 'gif', '-y', output,
        ], signal, line => {
          if (!line.startsWith('frame=')) return
          encoded = Number(line.slice(6))
          report({ stage, percent: Math.min(99, Math.floor(100 * encoded / frames)) })
        })
        if (encoded > frameLimit) throw tooLong()
        if ((await stat(output)).size <= config.maxBytes) {
          if (!encoded) throw invalid()
          return readFile(output)
        }
      }
      throw new HttpError(413, 'converted_too_large', 'Даже после сжатия GIF слишком большой. Попробуйте более короткий ролик.')
    } finally {
      active--
    }
  }
}
