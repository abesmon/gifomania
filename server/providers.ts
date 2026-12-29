import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Attribution, Provider, SearchPage } from '../shared/models.ts'
import { extensions, kinds } from '../shared/media.ts'
import { requireUser } from './auth.ts'
import type { Config, ProviderConfig } from './config.ts'
import { HttpError, notFound } from './errors.ts'
import { imageType } from './images.ts'
import { importSchema, tooLarge, type MediaLibrary } from './library.ts'

const pageSize = 12
const commonsName = 'Wikimedia Commons'
const searchParams = z.object({
  q: z.string().trim().min(1).max(150),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  media: z.enum(['gif', 'image']).default('gif'),
})
const resultSchema = z.object({
  title: z.string().trim().min(1).max(500),
  mediaUrl: z.string().min(1).max(4096).optional(),
  gifUrl: z.string().min(1).max(4096).optional(),
  kind: z.enum(kinds).optional(),
  previewUrl: z.string().max(4096).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  url: z.string().optional(),
  author: z.string().optional(),
  license: z.string().optional(),
  licenseUrl: z.string().optional(),
}).refine(item => item.mediaUrl || item.gifUrl)
  .transform(({ gifUrl, ...entry }) => ({ ...entry, mediaUrl: entry.mediaUrl ?? gifUrl! }))
type Entry = z.infer<typeof resultSchema>
const pageSchema = z.object({
  items: resultSchema.array().max(100),
  nextOffset: z.number().int().nonnegative().nullish(),
})
type Page = z.infer<typeof pageSchema>
type Source = Provider & {
  mediaOrigins: string[]
  search: (q: string, offset: number, media: 'gif' | 'image') => Promise<Page>
}
type Ticket = {
  userId: string
  provider: string
  entry: Entry
  source: Attribution
  expires: number
}

function unavailable() {
  return new HttpError(502, 'provider_failed', 'Источник не ответил или вернул некорректные данные. Повторите позже.')
}

async function download(url: string | URL, maxBytes: number, token?: string) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
      headers: {
        'User-Agent': 'Gifomania/1.0 (self-hosted reaction library, https://github.com/abesmon/gifomania)',
        ...(token && { Authorization: 'Bearer ' + token }),
      },
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw unavailable()
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body.cancel()
      throw tooLarge()
    }
    let length = 0
    const chunks: Uint8Array[] = []
    for await (const chunk of response.body) {
      length += chunk.byteLength
      if (length > maxBytes) throw tooLarge()
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, length)
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw unavailable()
  }
}

async function json(url: URL, token?: string): Promise<unknown> {
  try {
    return JSON.parse((await download(url, 2 * 1024 * 1024, token)).toString('utf8'))
  } catch {
    throw unavailable()
  }
}

function plainText(html: string | undefined) {
  // Decode each source entity once, even when its text contains another entity.
  return html?.replace(/<[^>]*>/g, ' ').replace(/&(?:amp|quot);/g, entity => entity === '&amp;' ? '&' : '"')
    .replace(/\s+/g, ' ').trim().slice(0, 250) || undefined
}

function httpLink(value?: string) {
  if (!value || value.length > 4096 || !URL.canParse(value)) return
  const url = new URL(value)
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return
  return url.href
}

const commonsPage = z.object({
  error: z.object({ code: z.string() }).optional(),
  continue: z.object({ gsroffset: z.number() }).optional(),
  query: z.object({ pages: z.array(z.object({
    title: z.string(), index: z.number(),
    imageinfo: z.object({
      mime: z.string(), size: z.number(), url: z.string(), thumburl: z.string().optional(),
      descriptionurl: z.string(), width: z.number(), height: z.number(),
      extmetadata: z.record(z.string(), z.object({ value: z.string() })).optional(),
    }).array().optional(),
  })) }).optional(),
})

function commons(maxBytes: number): Source {
  return {
    id: 'commons', name: commonsName,
    mediaOrigins: ['https://upload.wikimedia.org', 'https://thumb.wikimedia.org'],
    async search(q, offset, media) {
      const url = new URL('https://commons.wikimedia.org/w/api.php')
      url.search = new URLSearchParams({
        action: 'query', format: 'json', formatversion: '2', generator: 'search',
        gsrsearch: q + (media === 'image' ? ' filetype:bitmap -filemime:gif' : ' filemime:gif'),
        gsrnamespace: '6', gsrlimit: String(pageSize), gsroffset: String(offset),
        prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '330',
        iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl',
      }).toString()
      let parsed = commonsPage.safeParse(await json(url))
      // Commons sometimes returns HTTP 200 with a busy error during search peaks.
      if (parsed.success && parsed.data.error?.code === 'cirrussearch-too-busy-error') {
        await delay(1100)
        url.searchParams.set('gsrlimit', '6')
        parsed = commonsPage.safeParse(await json(url))
        if (parsed.success && parsed.data.error?.code === 'cirrussearch-too-busy-error') {
          throw new HttpError(503, 'provider_busy', 'Поиск Wikimedia Commons перегружен. Попробуйте ещё раз чуть позже.')
        }
      }
      if (!parsed.success || parsed.data.error) throw unavailable()
      const items: Entry[] = []
      for (const page of (parsed.data.query?.pages ?? []).sort((a, b) => a.index - b.index)) {
        const info = page.imageinfo?.[0]
        if (!info || info.size > maxBytes || !Object.hasOwn(extensions, info.mime)) continue
        if ((media === 'gif') !== (info.mime === 'image/gif')) continue
        const meta = info.extmetadata
        items.push({
          title: page.title.replace(/^File:/, '').replace(/\.(gif|jpe?g|png|webp|avif)$/i, '').replaceAll('_', ' '),
          width: info.width, height: info.height, mediaUrl: info.url, kind: media,
          previewUrl: info.thumburl, url: info.descriptionurl,
          author: meta?.Artist?.value, license: meta?.LicenseShortName?.value,
          licenseUrl: meta?.LicenseUrl?.value,
        })
      }
      return { items, nextOffset: parsed.data.continue?.gsroffset ?? null }
    },
  }
}

function custom(config: ProviderConfig): Source {
  return {
    id: config.id, name: config.name,
    mediaOrigins: [config.url, ...config.mediaOrigins].map(value => new URL(value).origin),
    async search(q, offset) {
      const url = new URL(config.url)
      url.searchParams.set('q', q)
      url.searchParams.set('offset', String(offset))
      url.searchParams.set('limit', String(pageSize))
      const parsed = pageSchema.safeParse(await json(url, config.token))
      if (!parsed.success) throw unavailable()
      return parsed.data
    },
  }
}

export function createSources(config: Config) {
  return [...(config.commons ? [commons(config.maxBytes)] : []), ...config.sources.map(custom)]
}

export function registerProviders(app: FastifyInstance, library: MediaLibrary, sources: Source[], config: Config) {
  // Clients receive a short-lived handle, never the provider token or an arbitrary URL fetch endpoint.
  const tickets = new Map<string, Ticket>()
  function getTicket(userId: string, provider: string, key: string) {
    const ticket = tickets.get(key)
    if (!ticket || ticket.userId !== userId || provider !== ticket.provider || ticket.expires <= Date.now()) {
      throw new HttpError(410, 'expired_result', 'Срок действия результата истёк. Повторите поиск.')
    }
    return ticket
  }
  type BySource = { Params: { provider: string } }
  const limited = { config: { rateLimit: { max: 40, timeWindow: '1 minute' } } }
  app.get<BySource>('/sources/:provider/search', limited, async (request): Promise<SearchPage> => {
    const userId = requireUser(request).id
    const provider = sources.find(p => p.id === request.params.provider)
    if (!provider) throw notFound()
    const { q, offset, media } = searchParams.parse(request.query)
    const page = await provider.search(q, offset, media)
    const items = []
    for (const entry of page.items) {
      if (![entry.mediaUrl, entry.previewUrl ?? entry.mediaUrl].every(link =>
        httpLink(link) && provider.mediaOrigins.includes(new URL(link).origin))) continue
      const source = {
        name: provider.name, url: httpLink(entry.url), author: plainText(entry.author),
        license: plainText(entry.license), licenseUrl: httpLink(entry.licenseUrl),
      }
      const key = randomUUID()
      if (tickets.size >= 4000) tickets.delete(tickets.keys().next().value!)
      // Keep only the import/preview fields, never the raw attribution markup.
      const { title, kind, mediaUrl, previewUrl } = entry
      tickets.set(key, {
        userId, provider: provider.id, entry: { title, kind, mediaUrl, previewUrl },
        source, expires: Date.now() + 30 * 60_000,
      })
      items.push({
        key, title: entry.title, source, width: entry.width ?? 320, height: entry.height ?? 240,
        previewUrl: '/api/v1/sources/' + provider.id + '/preview/' + key,
      })
    }
    const next = page.nextOffset
    return { items, nextOffset: next && next > offset && next <= 10000 ? next : null }
  })

  app.get<{ Params: { provider: string; key: string } }>('/sources/:provider/preview/:key', async (request, reply) => {
    const { provider, key } = request.params
    const { entry } = getTicket(requireUser(request).id, provider, key)
    const data = await download(entry.previewUrl ?? entry.mediaUrl, config.maxBytes)
    const type = imageType(data)
    if (!type) throw unavailable()
    return reply.type(type).send(data)
  })

  const importRequest = importSchema.extend({ key: z.uuid() })
  app.post<BySource>('/sources/:provider/import', limited, async (request, reply) => {
    const { id } = requireUser(request)
    const { key, ...destination } = importRequest.parse(request.body)
    const { entry, source } = getTicket(id, request.params.provider, key)
    const data = await download(entry.mediaUrl, config.maxBytes)
    const title = entry.title.slice(0, 120).toWellFormed()
    const item = await library.add(id, data, title, { title, ...destination, ...(entry.kind && { kind: entry.kind }) }, { source })
    return reply.code(201).send(item)
  })
}
