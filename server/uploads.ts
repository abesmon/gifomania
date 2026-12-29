import { createWriteStream } from 'node:fs'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Processing } from '../shared/models.ts'
import { stickerMaxBytes } from '../shared/media.ts'
import { requireUser } from './auth.ts'
import type { Config } from './config.ts'
import { HttpError } from './errors.ts'
import { imageType } from './images.ts'
import { metadataSchema, type MediaLibrary } from './library.ts'
import { createStickerRenderer } from './stickers.ts'
import { createVideoConverter } from './video.ts'

async function readForm(request: FastifyRequest, path: string) {
  let file: { name: string; size: number } | undefined
  let metadata: unknown = {}
  for await (const part of request.parts()) {
    if (part.type === 'file') {
      if (part.fieldname !== 'file' || file) {
        part.file.resume()
        throw new HttpError(400, 'invalid_file_field', 'Передайте один файл в поле file.')
      }
      // Spool the original to a private, seekable file, including MP4s with a trailing moov atom.
      const output = createWriteStream(path, { flags: 'wx', mode: 0o600 })
      await pipeline(part.file, output)
      if (part.file.truncated) throw new HttpError(413, 'too_large', 'Файл превышает допустимый размер.')
      file = { name: part.filename || 'image', size: output.bytesWritten }
    } else {
      if (part.fieldname !== 'metadata' || part.valueTruncated) {
        throw new HttpError(400, 'invalid_field', 'Допустимы только поля file и metadata.')
      }
      try {
        metadata = typeof part.value === 'string' ? JSON.parse(part.value) : part.value
      } catch {
        throw new HttpError(400, 'invalid_metadata', 'В поле metadata ожидается JSON.')
      }
    }
  }
  if (!file) throw new HttpError(400, 'missing_file', 'Добавьте файл в поле file.')
  return { ...file, metadata: metadataSchema.parse(metadata) }
}

async function identify(path: string) {
  const file = await open(path, 'r')
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(128), 0, 128, 0)
    const header = buffer.toString('latin1', 0, bytesRead)
    if (imageType(buffer)) return 'image'
    if (buffer.toString('hex', 0, 3) === '1f8b08') return 'tgs'
    if (buffer.toString('hex', 0, 4) === '1a45dfa3' && header.includes('webm')) return 'webm'
    if (header.slice(4, 8) === 'ftyp' && /^(isom|iso[0-9a-z]|mp4[12v ]|avc1|av01|dash|M4V |MSNV|F4V |cmf[sc])$/i.test(header.slice(8, 12))) return 'MP4'
    return null
  } finally {
    await file.close()
  }
}

const uploadId = z.string().regex(/^[a-f0-9]{32}$/)

export function registerUploads(app: FastifyInstance, library: MediaLibrary, config: Config) {
  const convert = createVideoConverter(config)
  const render = createStickerRenderer()
  // Clients can track their own in-flight requests without a persistent job system.
  const pending = new Map<string, Processing>()
  app.get<{ Params: { id: string } }>('/uploads/:id', async (request, reply) => {
    const key = requireUser(request).id + ':' + uploadId.parse(request.params.id)
    return pending.get(key) ?? reply.code(204).send()
  })

  app.post('/gifs', async (request, reply) => {
    const user = requireUser(request)
    if (!request.isMultipart()) throw new HttpError(415, 'multipart_required', 'Ожидается multipart/form-data.')
    const id = uploadId.optional().parse(request.headers['x-upload-id'])
    const key = id && user.id + ':' + id
    if (key && pending.has(key)) throw new HttpError(409, 'upload_in_progress', 'Этот идентификатор загрузки уже используется.')
    const report = (progress: Processing) => { if (key) pending.set(key, progress) }
    const controller = new AbortController()
    const onClose = () => controller.abort()
    reply.raw.once('close', onClose)
    let dir: string | undefined
    try {
      report({ stage: 'checking', percent: null })
      dir = await mkdtemp(join(tmpdir(), 'gifomania-upload-'))
      const input = join(dir, 'source')
      const file = await readForm(request, input)
      const type = await identify(input)
      const limit = type === 'MP4' ? config.maxVideoBytes : type === 'tgs' || type === 'webm' ? stickerMaxBytes : config.maxBytes
      if (file.size > limit) throw new HttpError(413, 'file_too_large', 'Файл превышает лимит ' + limit / 1048576 + ' МБ.')
      if (!type) throw new HttpError(422, 'unsupported_media', 'Поддерживаются GIF, JPEG, PNG, WebP, AVIF, MP4 и стикеры TGS или WebM.')
      let data: Buffer
      let sticker
      if (type === 'tgs' || type === 'webm') {
        report({ stage: 'rendering', percent: null })
        data = await render(type, input, dir, controller.signal)
        sticker = { extension: type, data: await readFile(input) } as const
      } else {
        data = type === 'MP4' ? await convert(input, dir, controller.signal, report) : await readFile(input)
      }
      if (controller.signal.aborted) return
      const name = type === 'MP4' ? file.name.replace(/\.[^./\\]+$/, '') + '.gif' : file.name
      report({ stage: 'saving', percent: null })
      const item = await library.add(user.id, data, name, file.metadata, { sticker })
      return reply.code(201).header('Location', '/api/v1/gifs/' + item.id).send(item)
    } finally {
      reply.raw.off('close', onClose)
      if (key) pending.delete(key)
      if (dir) await rm(dir, { recursive: true, force: true })
    }
  })
}
