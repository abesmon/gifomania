import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { z } from 'zod'
import { normalize, searchable, terms } from '../shared/search.ts'
import type { Attribution, Facet, Gif, Library, Metadata, Page } from '../shared/models.ts'
import type { Config } from './config.ts'
import { HttpError, notFound } from './errors.ts'

const tag = z.string().trim().transform(s => s.replace(/^#+/, '').trim())
  .pipe(z.string().min(1).max(40).regex(/^[^,\n]+$/))
export const metadataSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000),
  tags: tag.array().max(24).transform(tags => {
    const seen = new Set<string>()
    return tags.filter(name => {
      const key = normalize(name)
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
  }),
  emoji: z.string().trim().max(64),
  vibe: z.string().trim().max(40),
  favorite: z.boolean(),
}).partial().strict()

export const listSchema = z.object({
  q: z.string().trim().max(200).default(''),
  tag: z.string().trim().max(40).optional(),
  vibe: z.string().trim().max(40).optional(),
  favorite: z.enum(['true', 'false']).optional(),
  sort: z.enum(['newest', 'oldest', 'title', 'largest']).default('newest'),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  offset: z.coerce.number().int().min(0).max(10000000).default(0),
}).strict()

const orders = {
  newest: 'created_at DESC, rowid DESC',
  oldest: 'created_at ASC, rowid ASC',
  title: 'norm(title), rowid DESC',
  largest: 'size DESC, rowid DESC',
}
type Row = Omit<Gif, 'tags' | 'source' | 'favorite' | 'fileUrl' | 'previewUrl'> &
  { tags: string; source: string | null; favorite: number }
const columns = `id, filename, size, width, height, duration_ms durationMs,
  title, description, tags, vibe, emoji, favorite, source, created_at createdAt, updated_at updatedAt`

function asGif(row: Row): Gif {
  const url = '/api/v1/gifs/' + row.id
  return {
    ...row,
    favorite: !!row.favorite,
    tags: JSON.parse(row.tags),
    source: row.source && JSON.parse(row.source),
    fileUrl: url + '/original.gif',
    previewUrl: url + '/preview.webp',
  }
}

function filenameFor(name: string) {
  const clean = name.replace(/^.*[\\/]/, '').replace(/\.gif$/i, '')
    .replace(/[\x00-\x1f\x7f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '').trim()
  return (clean.slice(0, 160).toWellFormed() || 'image') + '.gif'
}

export function tooLarge() {
  return new HttpError(413, 'file_too_large', 'GIF превышает допустимый размер файла.')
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

async function analyze(data: Buffer) {
  const invalid = () => new HttpError(422, 'invalid_gif', 'Не удалось прочитать GIF. Проверьте формат и целостность файла.')
  if (!hasCompleteStream(data)) throw invalid()
  try {
    const image = sharp(data, { limitInputPixels: 24_000_000, failOn: 'warning' })
    const { width, height, pages = 1, delay = [], format } = await image.metadata()
    if (format !== 'gif' || !width || !height) throw invalid()
    if (width > 8192 || height > 8192 || pages > 1500 || width * height * pages > 200_000_000) {
      throw new HttpError(422, 'too_many_pixels', 'Слишком большое разрешение или слишком много кадров.')
    }
    const preview = await image.resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).toBuffer()
    const durationMs = pages === 1 ? 0 : delay.reduce((sum, ms) => sum + ms, 0)
    return { width, height, durationMs, preview }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw invalid()
  }
}

export function createLibrary(db: DatabaseSync, config: Config) {
  const folder = join(config.dataDir, 'files')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const paths = (id: string) => ({ original: join(folder, id + '.gif'), preview: join(folder, id + '.webp') })
  const removeFiles = async (id: string) => {
    for (const path of Object.values(paths(id))) await rm(path, { force: true })
  }

  function find(userId: string, id: string): Gif {
    const row = db.prepare('SELECT ' + columns + ' FROM gifs WHERE user_id = ? AND id = ?').get(userId, id)
    if (!row) throw notFound()
    return asGif(row as Row)
  }

  function list(userId: string, query: z.infer<typeof listSchema>): Page<Gif> {
    const clauses = ['user_id = ?']
    const params: (string | number)[] = [userId]
    for (const term of terms(query.q)) {
      clauses.push('instr(search, ?) > 0')
      params.push(term)
    }
    if (query.tag) {
      clauses.push('EXISTS(SELECT 1 FROM json_each(tags) WHERE norm(value) = ?)')
      params.push(normalize(query.tag))
    }
    if (query.vibe) {
      clauses.push('norm(vibe) = ?')
      params.push(normalize(query.vibe))
    }
    if (query.favorite !== undefined) {
      clauses.push('favorite = ?')
      params.push(Number(query.favorite === 'true'))
    }
    const { offset, limit, sort } = query
    const where = ' FROM gifs WHERE ' + clauses.join(' AND ')
    const total = Number(db.prepare('SELECT COUNT(*) n' + where).get(...params)?.n)
    const rows = db.prepare('SELECT ' + columns + where + ' ORDER BY ' + orders[sort] + ' LIMIT ? OFFSET ?')
      .all(...params, limit, offset) as Row[]
    return { items: rows.map(asGif), offset, limit, total }
  }

  function stats(userId: string): Library {
    const row = db.prepare(`
      SELECT COUNT(*) total, COALESCE(SUM(favorite),0) favorites, COALESCE(SUM(size),0) bytes
      FROM gifs WHERE user_id = ?
    `).get(userId) as Pick<Library, 'total' | 'favorites' | 'bytes'>
    const tags = db.prepare(`
      SELECT min(t.value) name, COUNT(*) count FROM gifs g, json_each(g.tags) t
      WHERE g.user_id = ? GROUP BY norm(t.value) ORDER BY count DESC, norm(name)
    `).all(userId) as Facet[]
    const vibes = db.prepare(`
      SELECT min(vibe) name, COUNT(*) count FROM gifs
      WHERE user_id = ? AND vibe != '' GROUP BY norm(vibe) ORDER BY count DESC, norm(name)
    `).all(userId) as Facet[]
    return { ...row, tags, vibes }
  }

  async function add(userId: string, data: Buffer, name: string, meta: Partial<Metadata>, source?: Attribution) {
    if (data.length > config.maxBytes) throw tooLarge()
    const digest = createHash('sha256').update(data).digest('hex')
    function checkDuplicate() {
      const row = db.prepare('SELECT id FROM gifs WHERE user_id = ? AND sha256 = ?').get(userId, digest)
      if (row) throw new HttpError(409, 'duplicate', 'Такая гифка уже есть.', find(userId, String(row.id)))
    }
    checkDuplicate()
    const { width, height, durationMs, preview } = await analyze(data)
    const filename = filenameFor(name)
    const id = randomUUID()
    const values = {
      title: filename.slice(0, -4).slice(0, 120).toWellFormed(), description: '', tags: [],
      vibe: '', emoji: '', favorite: false, ...meta,
    }
    const now = new Date().toISOString()
    try {
      await writeFile(paths(id).original, data, { flag: 'wx', mode: 0o600 })
      await writeFile(paths(id).preview, preview, { flag: 'wx', mode: 0o600 })
      const result = db.prepare(`
        INSERT INTO gifs (id, user_id, sha256, filename, size, width, height, duration_ms, title, description,
          tags, vibe, emoji, favorite, search, source, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,sha256) DO NOTHING
      `).run(id, userId, digest, filename, data.length, width, height, durationMs, values.title, values.description,
        JSON.stringify(values.tags), values.vibe, values.emoji, +values.favorite, searchable({ filename, ...values }),
        source ? JSON.stringify(source) : null, now, now)
      if (!result.changes) checkDuplicate()
    } catch (error) {
      await removeFiles(id)
      throw error
    }
    return find(userId, id)
  }

  function update(userId: string, id: string, changes: Partial<Metadata>) {
    const gif = { ...find(userId, id), ...changes }
    db.prepare(`UPDATE gifs SET title=?, description=?, tags=?, vibe=?, emoji=?, favorite=?, search=?, updated_at=?
      WHERE id=? AND user_id=?`).run(gif.title, gif.description, JSON.stringify(gif.tags), gif.vibe, gif.emoji,
      +gif.favorite, searchable(gif), new Date().toISOString(), id, userId)
    return find(userId, id)
  }

  async function remove(userId: string, id: string) {
    const result = db.prepare('DELETE FROM gifs WHERE user_id = ? AND id = ?').run(userId, id)
    if (!result.changes) throw notFound()
    await removeFiles(id)
  }

  return { find, list, stats, add, update, remove, paths }
}

export type GifLibrary = ReturnType<typeof createLibrary>
