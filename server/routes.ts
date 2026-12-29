import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Pick } from '../shared/models.ts'
import { findSession, requireUser, sessionHash } from './auth.ts'
import type { Config } from './config.ts'
import { HttpError, notFound } from './errors.ts'
import { listSchema, metadataSchema, type GifLibrary } from './library.ts'

type ById = { Params: { id: string } }

async function getUpload(request: FastifyRequest) {
  if (!request.isMultipart()) throw new HttpError(415, 'multipart_required', 'Ожидается multipart/form-data.')
  let image: { data: Buffer; name: string } | undefined
  let metadata: unknown = {}
  for await (const part of request.parts()) {
    if (part.type === 'file') {
      if (part.fieldname !== 'file') {
        part.file.resume()
        throw new HttpError(400, 'invalid_file_field', 'Файл нужно передать в поле file.')
      }
      image = { data: await part.toBuffer(), name: part.filename || 'image.gif' }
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
  if (!image) throw new HttpError(400, 'missing_file', 'Добавьте GIF в поле file.')
  return { ...image, metadata: metadataSchema.parse(metadata) }
}

export function registerLibrary(app: FastifyInstance, library: GifLibrary, config: Config) {
  app.get('/library', async request => library.stats(requireUser(request).id))
  app.get('/gifs', async request => library.list(requireUser(request).id, listSchema.parse(request.query)))
  app.get<ById>('/gifs/:id', async request => library.find(requireUser(request).id, request.params.id))

  app.post('/gifs', async (request, reply) => {
    const user = requireUser(request)
    const upload = await getUpload(request)
    const gif = await library.add(user.id, upload.data, upload.name, upload.metadata)
    return reply.code(201).header('Location', '/api/v1/gifs/' + gif.id).send(gif)
  })

  app.patch<ById>('/gifs/:id', async request => {
    const user = requireUser(request)
    const changes = metadataSchema.parse(request.body)
    return library.update(user.id, request.params.id, changes)
  })

  app.delete<ById>('/gifs/:id', async (request, reply) => {
    await library.remove(requireUser(request).id, request.params.id)
    return reply.code(204).send()
  })

  app.get<ById & { Querystring: { download?: string } }>('/gifs/:id/original.gif', async (request, reply) => {
    const gif = library.find(requireUser(request).id, request.params.id)
    const type = request.query.download === '1' ? 'attachment' : 'inline'
    const filename = encodeURIComponent(gif.filename).replace(/'/g, '%27')
    return reply.type('image/gif')
      .header('Content-Length', gif.size)
      .header('Content-Disposition', type + '; filename="gifomania.gif"; filename*=UTF-8\'\'' + filename)
      .send(createReadStream(library.paths(gif.id).original))
  })

  app.get<ById>('/gifs/:id/preview.webp', async (request, reply) => {
    const gif = library.find(requireUser(request).id, request.params.id)
    return reply.type('image/webp').send(createReadStream(library.paths(gif.id).preview))
  })

  app.post<ById>('/picks/:id', async (request, reply) => {
    const user = requireUser(request)
    const picks: Pick[] = JSON.parse(await readFile(join(config.picksDir, 'index.json'), 'utf8'))
    const pick = picks.find(item => item.id === request.params.id)
    if (!pick) throw notFound()
    const { title, description, tags, vibe, emoji, filename } = pick
    const data = await readFile(join(config.picksDir, filename))
    const gif = await library.add(user.id, data, filename, { title, description, tags, vibe, emoji }, { name: 'Gifomania' })
    return reply.code(201).send(gif)
  })
}

export function registerTransfers(app: FastifyInstance, library: GifLibrary, db: DatabaseSync) {
  const transfers = new Map<string, { hash: string; gifId: string; expires: number }>()
  const limited = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }
  app.post<ById>('/gifs/:id/transfer', limited, async (request, reply) => {
    const user = requireUser(request, true)
    const { key } = z.object({ key: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(request.body)
    const gif = library.find(user.id, request.params.id)
    if (transfers.has(key)) throw new HttpError(409, 'key_in_use', 'Создайте новую ссылку.')
    if (transfers.size >= 1024) transfers.delete(transfers.keys().next().value!)
    const expires = Date.now() + 120_000
    transfers.set(key, { hash: sessionHash(request), gifId: gif.id, expires })
    return reply.code(201).send({ expiresAt: new Date(expires).toISOString() })
  })

  app.get<{ Params: { key: string } }>('/transfers/:key/original.gif', async (request, reply) => {
    const ticket = transfers.get(request.params.key)
    if (!ticket || ticket.expires <= Date.now()) throw notFound()
    const user = findSession(db, ticket.hash)
    if (!user) throw notFound()
    const gif = library.find(user.id, ticket.gifId)
    return reply.type('image/gif').header('Content-Length', gif.size)
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .send(createReadStream(library.paths(gif.id).original))
  })
}
