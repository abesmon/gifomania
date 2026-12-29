import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { extensions } from '../shared/media.ts'
import type { Pick } from '../shared/models.ts'
import { findSession, requireUser, sessionHash } from './auth.ts'
import type { Config } from './config.ts'
import { HttpError, notFound } from './errors.ts'
import { importSchema, listSchema, metadataSchema, type MediaLibrary } from './library.ts'

type ById = { Params: { id: string } }

function disposition(name: string, download: boolean) {
  const filename = encodeURIComponent(name).replace(/'/g, '%27')
  const ext = name.split('.').at(-1)
  return (download ? 'attachment' : 'inline') + '; filename="gifomania.' + ext + '"; filename*=UTF-8\'\'' + filename
}

export function registerLibrary(app: FastifyInstance, library: MediaLibrary, config: Config) {
  const statsQuery = z.object({ facetsFor: z.uuid().optional() })
  app.get('/library', async request => library.stats(requireUser(request).id, statsQuery.parse(request.query).facetsFor))
  app.get('/gifs', async request => library.list(requireUser(request).id, listSchema.parse(request.query)))
  app.get<ById>('/gifs/:id', async request => library.find(requireUser(request).id, request.params.id))

  app.patch<ById>('/gifs/:id', async request => {
    const user = requireUser(request)
    const changes = metadataSchema.parse(request.body)
    return library.update(user.id, request.params.id, changes)
  })

  app.delete<ById>('/gifs/:id', async (request, reply) => {
    await library.remove(requireUser(request).id, request.params.id)
    return reply.code(204).send()
  })

  app.get<{ Params: { id: string; ext: string }; Querystring: { download?: string } }>('/gifs/:id/original.:ext', async (request, reply) => {
    const item = library.find(requireUser(request).id, request.params.id)
    const ext = extensions[item.mimeType]
    if (request.params.ext !== ext) throw notFound()
    return reply.type(item.mimeType)
      .header('Content-Length', item.size)
      .header('Content-Disposition', disposition(item.filename, request.query.download === '1'))
      .send(createReadStream(library.paths(item).original))
  })

  app.get<ById>('/gifs/:id/sticker', async (request, reply) => {
    const item = library.find(requireUser(request).id, request.params.id)
    if (!item.stickerFile) throw notFound()
    return reply.type('application/octet-stream')
      .header('Content-Length', item.stickerFile.size)
      .header('Content-Disposition', disposition(item.stickerFile.filename, true))
      .send(createReadStream(library.paths(item).sticker))
  })

  app.get<ById>('/gifs/:id/preview.webp', async (request, reply) => {
    const item = library.find(requireUser(request).id, request.params.id)
    return reply.type('image/webp').send(createReadStream(library.paths(item).preview))
  })

  app.post<ById>('/picks/:id', async (request, reply) => {
    const user = requireUser(request)
    const destination = importSchema.parse(request.body ?? {})
    const picks: Pick[] = JSON.parse(await readFile(join(config.picksDir, 'index.json'), 'utf8'))
    const pick = picks.find(item => item.id === request.params.id)
    if (!pick) throw notFound()
    const { title, description, tags, vibe, emoji, filename, kind } = pick
    const data = await readFile(join(config.picksDir, filename))
    const item = await library.add(user.id, data, filename, { title, description, tags, vibe, emoji, kind, ...destination },
      { source: { name: 'Gifomania' } })
    return reply.code(201).send(item)
  })
}

export function registerTransfers(app: FastifyInstance, library: MediaLibrary, db: DatabaseSync) {
  const transfers = new Map<string, { hash: string; itemId: string; expires: number }>()
  const limited = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }
  app.post<ById>('/gifs/:id/transfer', limited, async (request, reply) => {
    const user = requireUser(request, true)
    const { key } = z.object({ key: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(request.body)
    const item = library.find(user.id, request.params.id)
    if (transfers.has(key)) throw new HttpError(409, 'key_in_use', 'Создайте новую ссылку.')
    if (transfers.size >= 1024) transfers.delete(transfers.keys().next().value!)
    const expires = Date.now() + 120_000
    transfers.set(key, { hash: sessionHash(request), itemId: item.id, expires })
    return reply.code(201).send({ expiresAt: new Date(expires).toISOString() })
  })

  app.get<{ Params: { key: string; ext: string } }>('/transfers/:key/original.:ext', async (request, reply) => {
    const ticket = transfers.get(request.params.key)
    if (!ticket || ticket.expires <= Date.now()) throw notFound()
    const user = findSession(db, ticket.hash)
    if (!user) throw notFound()
    const item = library.find(user.id, ticket.itemId)
    if (request.params.ext !== extensions[item.mimeType]) throw notFound()
    return reply.type(item.mimeType).header('Content-Length', item.size)
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .send(createReadStream(library.paths(item).original))
  })
}
