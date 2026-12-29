import Fastify, { LogController } from 'fastify'
import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import serveStatic from '@fastify/static'
import { ZodError } from 'zod'
import { registerAuth } from './auth.ts'
import { registerCollections } from './collections.ts'
import type { Config } from './config.ts'
import { openDatabase } from './database.ts'
import { HttpError } from './errors.ts'
import { createLibrary } from './library.ts'
import { createSources, registerProviders } from './providers.ts'
import { registerLibrary, registerTransfers } from './routes.ts'
import { registerUploads } from './uploads.ts'

const csp = [
  "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'",
  "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ')

export async function buildApp(config: Config, logger = false) {
  const app = Fastify({ logger, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 32 * 1024, requestTimeout: 600_000 })
  const db = openDatabase(config.dataDir)
  const library = createLibrary(db, config)
  const sources = createSources(config)
  app.addHook('onClose', async () => db.close())

  app.addHook('onRequest', async (_request, reply) => {
    reply.headers({
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    })
  })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({ code: error.code, message: error.message, existing: error.existing })
    }
    if (error instanceof ZodError) {
      const issue = error.issues[0]
      const custom = issue && /[А-Яа-я]/.test(issue.message)
      const field = issue?.path[0]
      return reply.code(400).send({ code: 'validation_error',
        message: custom ? issue.message : field ? 'Проверьте поле «' + String(field) + '».' : 'Проверьте параметры запроса.' })
    }
    const status = Number((error as { statusCode?: number }).statusCode)
    if (status === 413) return reply.code(413).send({ code: 'too_large', message: 'Превышен лимит размера или числа файлов.' })
    if (status === 429) return reply.code(429).send({ code: 'rate_limit', message: 'Слишком много запросов. Повторите через минуту.' })
    if (status >= 400 && status < 500) {
      return reply.code(status).send({ code: 'bad_request', message: 'Некорректный запрос.' })
    }
    request.log.error({ err: error }, 'Ошибка сервера')
    return reply.code(500).send({ code: 'server_error', message: 'Ошибка сервера. Попробуйте ещё раз.' })
  })
  app.setNotFoundHandler(async (_request, reply) => reply.code(404).send({ code: 'not_found', message: 'Ничего не найдено.' }))
  app.get('/healthz', async () => {
    db.prepare('SELECT 1 FROM users LIMIT 1').get()
    return { status: 'ok' }
  })

  await app.register(async api => {
    api.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (request.method === 'GET' || request.method === 'HEAD' || request.headers.authorization) return
      const origin = request.headers.origin
      const expected = config.origin || (request.headers['x-forwarded-proto'] === 'https' ? 'https://' : 'http://') + request.host
      if ((origin && origin !== expected) || request.headers['sec-fetch-site'] === 'cross-site') {
        throw new HttpError(403, 'invalid_origin', 'Проверьте адрес сайта и настройку PUBLIC_URL.')
      }
    })
    await api.register(cookie)
    await api.register(multipart, {
      limits: { files: 1, fields: 1, fileSize: Math.max(config.maxBytes, config.maxVideoBytes), fieldSize: 16_384, parts: 3 },
    })
    await api.register(rateLimit, { global: false })
    registerAuth(api, db, config, sources.map(({ id, name }) => ({ id, name })))
    registerLibrary(api, library, config)
    registerCollections(api, library.collections)
    registerUploads(api, library, config)
    registerTransfers(api, library, db)
    registerProviders(api, library, sources, config)
  }, { prefix: '/api/v1' })

  if (config.serveStatic) {
    await app.register(serveStatic, {
      root: config.publicDir,
      setHeaders(response, path) {
        if (path.includes('/assets/')) response.header('Cache-Control', 'public, max-age=31536000, immutable')
        else if (path.endsWith('.html') || path.endsWith('.json')) response.header('Cache-Control', 'no-cache')
      },
    })
  }
  await app.ready()
  return app
}
