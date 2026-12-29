import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const bool = (value: boolean) => z.enum(['true', 'false']).default(value ? 'true' : 'false').transform(v => v === 'true')
const httpUrl = z.url({ protocol: /^https?$/ }).refine(value => {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return !url.username && !url.password && !url.hash
})

const provider = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/).refine(value => value !== 'commons'),
  name: z.string().trim().min(1).max(60),
  url: httpUrl,
  token: z.string().optional(),
  mediaOrigins: z.array(httpUrl).max(20).default([]),
}).strict()
export type ProviderConfig = z.infer<typeof provider>

const environment = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('127.0.0.1'),
  DATA_DIR: z.string().min(1).default('data'),
  STATIC_FILES: bool(true),
  REGISTRATION_OPEN: bool(false),
  SETUP_CODE: z.string().trim().max(1024).default(''),
  PUBLIC_URL: z.union([z.literal(''), httpUrl]).default(''),
  MAX_FILE_MB: z.coerce.number().int().min(1).max(100).default(25),
  MAX_VIDEO_MB: z.coerce.number().int().min(1).max(256).default(100),
  MAX_VIDEO_SECONDS: z.coerce.number().int().min(1).max(120).default(60),
  ENABLE_COMMONS: bool(true),
  GIF_SOURCES: z.string().default('[]'),
})

export function getConfig(env: NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env)
  if (!parsed.success) {
    throw new Error('Проверьте переменные окружения ' + parsed.error.issues.map(i => i.path.join('.')).join(', '))
  }
  const cfg = parsed.data
  let sources: ProviderConfig[]
  try {
    sources = provider.array().max(20).parse(JSON.parse(cfg.GIF_SOURCES || '[]'))
  } catch {
    throw new Error('Некорректный GIF_SOURCES. Проверьте формат JSON и настройки провайдеров.')
  }
  if (new Set(sources.map(s => s.id)).size !== sources.length) throw new Error('ID источников должны быть уникальными.')
  if (cfg.SETUP_CODE && cfg.SETUP_CODE.length < 12) throw new Error('SETUP_CODE должен содержать не менее 12 символов.')
  return {
    host: cfg.HOST,
    port: cfg.PORT,
    dataDir: resolve(cfg.DATA_DIR),
    serveStatic: cfg.STATIC_FILES,
    publicDir: fileURLToPath(new URL('../dist/', import.meta.url)),
    picksDir: fileURLToPath(new URL(cfg.STATIC_FILES ? '../dist/picks/' : '../public/picks/', import.meta.url)),
    registrationOpen: cfg.REGISTRATION_OPEN,
    setupCode: cfg.SETUP_CODE,
    origin: cfg.PUBLIC_URL && new URL(cfg.PUBLIC_URL).origin,
    maxBytes: cfg.MAX_FILE_MB * 1024 * 1024,
    maxVideoBytes: cfg.MAX_VIDEO_MB * 1024 * 1024,
    maxVideoSeconds: cfg.MAX_VIDEO_SECONDS,
    commons: cfg.ENABLE_COMMONS,
    sources,
  }
}

export type Config = ReturnType<typeof getConfig>
