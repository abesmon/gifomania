import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import type { User, Provider, Session } from '../shared/models.ts'
import type { Config } from './config.ts'
import { transaction } from './database.ts'
import { HttpError, notFound } from './errors.ts'

declare module 'fastify' {
  interface FastifyRequest {
    identity: { user: User; method: 'cookie' | 'bearer' } | null
  }
}

const lifetime = 30 * 24 * 60 * 60
const cookieName = 'gifomania_session'
const limited = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }
const username = z.string().trim().regex(/^[\p{L}\p{N}_.-]{2,40}$/u, 'Логин должен содержать от 2 до 40 букв, цифр, точек, дефисов или подчёркиваний.')
const password = z.string().min(8, 'Нужно не менее 8 символов в пароле.').max(256, 'Пароль слишком длинный.')
const credentials = z.object({ username, password }).strict()
export const nameKey = (name: string) => name.normalize('NFKC').toLowerCase()
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex')
const randomSecret = () => randomBytes(32).toString('base64url')
const unauthorized = () => new HttpError(401, 'unauthorized', 'Войдите в аккаунт.')

function derive(value: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(value, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 }, (err, key) => {
      if (err) reject(err)
      else resolve(key)
    })
  })
}

export async function hashPassword(value: string) {
  const salt = randomSecret()
  const key = await derive(value, salt)
  return ['scrypt-v1', salt, key.toString('base64url')].join('$')
}

async function matches(value: string, stored?: string) {
  const [version, salt, hash] = stored?.split('$') ?? []
  const key = await derive(value, salt ?? 'absent-user')
  return version === 'scrypt-v1' && !!hash && timingSafeEqual(key, Buffer.from(hash, 'base64url'))
}

export function replacePassword(db: DatabaseSync, userId: string, oldHash: string, newHash: string) {
  transaction(db, () => {
    const changed = db.prepare('UPDATE users SET password = ? WHERE id = ? AND password = ?').run(newHash, userId, oldHash)
    if (!changed.changes) throw unauthorized()
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
    db.prepare('DELETE FROM tokens WHERE user_id = ?').run(userId)
  })
}

export function requireUser(request: FastifyRequest, sessionOnly = false) {
  if (!request.identity) throw unauthorized()
  if (sessionOnly && request.identity.method !== 'cookie') {
    throw new HttpError(403, 'session_required', 'Для управления аккаунтом войдите с паролем.')
  }
  return request.identity.user
}

export function sessionHash(request: FastifyRequest) {
  requireUser(request, true)
  return digest(request.cookies[cookieName]!)
}

export function findSession(db: DatabaseSync, hash: string) {
  return db.prepare(`
    SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.hash = ? AND s.expires > ?
  `).get(hash, Date.now()) as User | undefined
}

export function registerAuth(app: FastifyInstance, db: DatabaseSync, config: Config, providers: Provider[]) {
  const setupPath = join(config.dataDir, 'setup-code')
  const needsSetup = () => !config.registrationOpen && !db.prepare('SELECT 1 FROM users LIMIT 1').get()
  let code = config.setupCode
  if (needsSetup() && !code) {
    if (!existsSync(setupPath)) writeFileSync(setupPath, randomSecret() + '\n', { mode: 0o600, flag: 'wx' })
    code = readFileSync(setupPath, 'utf8').trim()
    if (code.length < 12) throw new Error('Некорректный код настройки в ' + setupPath)
    app.log.info('Для создания первого аккаунта прочитайте одноразовый код в ' + setupPath)
  }

  function session(user: User | null): Session {
    const setupRequired = needsSetup()
    return { user, providers, maxBytes: config.maxBytes, maxVideoBytes: config.maxVideoBytes,
      maxVideoSeconds: config.maxVideoSeconds, registrationOpen: config.registrationOpen,
      setupRequired, setupFromEnv: setupRequired && !!config.setupCode }
  }

  function login(reply: FastifyReply, user: User) {
    const secret = randomSecret()
    const now = Date.now()
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(secret), user.id, now + lifetime * 1000)
    const secure = config.origin ? config.origin.startsWith('https:') :
      reply.request.protocol === 'https' || reply.request.headers['x-forwarded-proto'] === 'https'
    reply.setCookie(cookieName, secret, { path: '/', secure, sameSite: 'lax', httpOnly: true, maxAge: lifetime })
    return session(user)
  }

  app.decorateRequest('identity', null)
  app.addHook('onRequest', async (request) => {
    const header = request.headers.authorization
    if (header !== undefined) {
      const token = /^Bearer (gm_[\w-]+)$/i.exec(header)?.[1]
      if (!token) throw unauthorized()
      const row = db.prepare(`
        SELECT u.id, u.username, t.id token_id, t.last_used_at FROM tokens t
        JOIN users u ON u.id = t.user_id WHERE t.hash = ?
      `).get(digest(token)) as (User & { token_id: string; last_used_at: string | null }) | undefined
      if (!row) throw unauthorized()
      request.identity = { user: { id: row.id, username: row.username }, method: 'bearer' }
      if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) {
        db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.token_id)
      }
    } else {
      const secret = request.cookies[cookieName]
      if (!secret) return
      const user = findSession(db, digest(secret))
      if (user) request.identity = { user, method: 'cookie' }
    }
  })

  app.get('/session', async request => session(request.identity?.user ?? null))

  app.post('/auth/register', limited, async (request, reply) => {
    const data = credentials.extend({ setupCode: z.string().trim().max(1024).optional() }).parse(request.body)
    const checkRegistration = () => {
      if (config.registrationOpen) return
      if (!needsSetup()) throw new HttpError(403, 'registration_closed', 'Регистрация закрыта.')
      if (!data.setupCode || !timingSafeEqual(Buffer.from(digest(data.setupCode)), Buffer.from(digest(code)))) {
        throw new HttpError(403, 'invalid_setup_code', 'Проверьте код первого запуска.')
      }
    }
    checkRegistration()
    const hash = await hashPassword(data.password)
    const user = { id: randomUUID(), username: data.username }
    transaction(db, () => {
      // A concurrent registration may have completed while hashing.
      checkRegistration()
      const result = db.prepare('INSERT INTO users VALUES (?, ?, ?, ?) ON CONFLICT(username_key) DO NOTHING')
        .run(user.id, user.username, nameKey(user.username), hash)
      if (!result.changes) throw new HttpError(409, 'username_taken', 'Этот логин уже занят.')
    })
    if (existsSync(setupPath)) rmSync(setupPath, { force: true })
    reply.code(201)
    return login(reply, user)
  })

  app.post('/auth/login', limited, async (request, reply) => {
    const data = credentials.parse(request.body)
    const user = db.prepare('SELECT id, username, password FROM users WHERE username_key = ?')
      .get(nameKey(data.username)) as (User & { password: string }) | undefined
    const valid = await matches(data.password, user?.password)
    if (!user || !valid || !db.prepare('SELECT 1 FROM users WHERE id = ? AND password = ?').get(user.id, user.password)) {
      throw new HttpError(401, 'invalid_credentials', 'Неверный логин или пароль.')
    }
    return login(reply, { id: user.id, username: user.username })
  })

  app.post('/auth/logout', async (request, reply) => {
    const secret = request.cookies[cookieName]
    if (secret) db.prepare('DELETE FROM sessions WHERE hash = ?').run(digest(secret))
    reply.clearCookie(cookieName, { path: '/' })
    return session(null)
  })

  app.post('/auth/password', limited, async (request, reply) => {
    const user = requireUser(request, true)
    const body = z.object({ currentPassword: password, newPassword: password }).strict().parse(request.body)
    const old = db.prepare('SELECT password FROM users WHERE id = ?').get(user.id)?.password as string
    if (!await matches(body.currentPassword, old)) throw new HttpError(403, 'invalid_password', 'Текущий пароль неверен.')
    const hash = await hashPassword(body.newPassword)
    replacePassword(db, user.id, old, hash)
    return login(reply, user)
  })

  app.get('/tokens', async request => {
    const user = requireUser(request, true)
    return db.prepare(`
      SELECT id, name, created_at createdAt, last_used_at lastUsedAt FROM tokens
      WHERE user_id = ? ORDER BY created_at DESC
    `).all(user.id)
  })

  app.post('/tokens', limited, async (request, reply) => {
    const user = requireUser(request, true)
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).strict().parse(request.body)
    const token = 'gm_' + randomSecret()
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    db.prepare('INSERT INTO tokens VALUES (?, ?, ?, ?, ?, NULL)').run(id, user.id, digest(token), name, createdAt)
    reply.code(201)
    return { id, name, token, createdAt, lastUsedAt: null }
  })

  app.delete<{ Params: { id: string } }>('/tokens/:id', async (request, reply) => {
    const user = requireUser(request, true)
    const result = db.prepare('DELETE FROM tokens WHERE id = ? AND user_id = ?').run(request.params.id, user.id)
    if (!result.changes) throw notFound()
    return reply.code(204).send()
  })
}
