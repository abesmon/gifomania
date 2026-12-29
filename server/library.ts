import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { extensions, kinds, originalName, type ImageMime } from '../shared/media.ts'
import { normalize, searchable, terms } from '../shared/search.ts'
import type { Attribution, Facet, Reaction, Library, Page } from '../shared/models.ts'
import { createCollections } from './collections.ts'
import { transaction } from './database.ts'
import type { Config } from './config.ts'
import { HttpError, notFound } from './errors.ts'
import { analyze } from './images.ts'

const tag = z.string().trim().transform(s => s.replace(/^#+/, '').trim())
  .pipe(z.string().min(1).max(40).regex(/^[^,\n]+$/))
export const metadataSchema = z.object({
  collectionIds: z.uuid().array().max(200).transform(values => [...new Set(values)]),
  kind: z.enum(kinds),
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

export const importSchema = metadataSchema.pick({ collectionIds: true })

export const listSchema = z.object({
  collection: z.uuid().optional(),
  kind: z.enum(kinds).optional(),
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
type Row = Omit<Reaction, 'tags' | 'source' | 'stickerFile' | 'favorite' | 'fileUrl' | 'previewUrl' | 'collectionIds'> &
  { tags: string; source: string | null; favorite: number; stickerFilename: string | null; stickerSize: number; collectionIds: string }
const columns = `id, filename, size, width, height, duration_ms durationMs,
  (SELECT json_group_array(collection_id) FROM collection_items WHERE gif_id = gifs.id) collectionIds,
  sticker_filename stickerFilename, sticker_size stickerSize,
  mime_type mimeType, kind, title, description, tags, vibe, emoji, favorite, source, created_at createdAt, updated_at updatedAt`

function asReaction({ stickerFilename, stickerSize, ...row }: Row): Reaction {
  const url = '/api/v1/gifs/' + row.id
  return {
    ...row,
    collectionIds: JSON.parse(row.collectionIds),
    favorite: !!row.favorite,
    tags: JSON.parse(row.tags),
    source: row.source && JSON.parse(row.source),
    stickerFile: stickerFilename ? { filename: stickerFilename, size: stickerSize, url: url + '/sticker' } : null,
    fileUrl: url + '/' + originalName(row.mimeType),
    previewUrl: url + '/preview.webp',
  }
}

function filenameFor(name: string, mime: ImageMime) {
  const clean = name.replace(/^.*[\\/]/, '').replace(/\.(gif|jpe?g|jfif|a?png|webp|avif|mp4|webm|tgs)$/i, '')
    .replace(/[\x00-\x1f\x7f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '').trim()
  return (clean.slice(0, 160).toWellFormed() || 'image') + '.' + extensions[mime]
}

export function tooLarge() {
  return new HttpError(413, 'file_too_large', 'Файл превышает допустимый размер.')
}

export function createLibrary(db: DatabaseSync, config: Config) {
  const collections = createCollections(db)
  const folder = join(config.dataDir, 'files')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // Keep legacy files in place. A WebP original must never share its preview path.
  const paths = ({ id, mimeType }: { id: string; mimeType: ImageMime }) => ({
    original: join(folder, id + (mimeType === 'image/gif' ? '.gif' : '.' + originalName(mimeType))),
    preview: join(folder, id + '.webp'),
    sticker: join(folder, id + '.sticker'),
  })
  const removeFiles = async (files: ReturnType<typeof paths>) => {
    for (const path of Object.values(files)) await rm(path, { force: true })
  }

  function find(userId: string, id: string): Reaction {
    const row = db.prepare('SELECT ' + columns + ' FROM gifs WHERE user_id = ? AND id = ?').get(userId, id)
    if (!row) throw notFound()
    return asReaction(row as Row)
  }

  function list(userId: string, query: z.infer<typeof listSchema>): Page<Reaction> {
    const clauses = ['user_id = ?']
    const params: (string | number)[] = [userId]
    if (query.collection) {
      collections.find(userId, query.collection)
      clauses.push('id IN (SELECT gif_id FROM collection_items WHERE collection_id = ?)')
      params.push(query.collection)
    }
    if (query.kind) {
      clauses.push('kind = ?')
      params.push(query.kind)
    }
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
    return { items: rows.map(asReaction), offset, limit, total }
  }

  function stats(userId: string, facetsFor?: string): Library {
    // Sidebar totals stay global. Only offer tags and vibes that can match in the open folder.
    if (facetsFor) collections.find(userId, facetsFor)
    const scope = facetsFor ? ' AND g.id IN (SELECT gif_id FROM collection_items WHERE collection_id = ?)' : ''
    const params = facetsFor ? [userId, facetsFor] : [userId]
    const row = db.prepare(`
      SELECT COUNT(*) total, COALESCE(SUM(favorite),0) favorites, COALESCE(SUM(size+sticker_size),0) bytes
      FROM gifs WHERE user_id = ?
    `).get(userId) as Pick<Library, 'total' | 'favorites' | 'bytes'>
    const tags = db.prepare(`
      SELECT min(t.value) name, COUNT(*) count FROM gifs g, json_each(g.tags) t
      WHERE g.user_id = ?${scope} GROUP BY norm(t.value) ORDER BY count DESC, norm(name)
    `).all(...params) as Facet[]
    const vibes = db.prepare(`
      SELECT min(vibe) name, COUNT(*) count FROM gifs g
      WHERE g.user_id = ? AND vibe != ''${scope} GROUP BY norm(vibe) ORDER BY count DESC, norm(name)
    `).all(...params) as Facet[]
    return { ...row, tags, vibes, collections: collections.list(userId) }
  }

  async function add(userId: string, data: Buffer, name: string, meta: z.infer<typeof metadataSchema>,
    options: { source?: Attribution; sticker?: { data: Buffer; extension: 'tgs' | 'webm' } } = {}) {
    const { source, sticker } = options
    if (data.length > config.maxBytes) throw tooLarge()
    const digest = createHash('sha256').update(sticker?.data ?? data).digest('hex')
    function checkDuplicate() {
      const row = db.prepare('SELECT id FROM gifs WHERE user_id = ? AND sha256 = ?').get(userId, digest)
      if (row) throw new HttpError(409, 'duplicate', 'Этот файл уже в коллекции.', find(userId, String(row.id)))
    }
    checkDuplicate()
    const { width, height, durationMs, preview, mimeType, kind } = await analyze(data)
    const filename = filenameFor(name, mimeType)
    const stem = filename.slice(0, filename.lastIndexOf('.'))
    const id = randomUUID()
    const files = paths({ id, mimeType })
    const values = {
      title: stem.slice(0, 120).toWellFormed(), description: '', tags: [], kind: sticker ? 'sticker' as const : kind,
      vibe: '', emoji: '', favorite: false, ...meta,
    }
    const now = new Date().toISOString()
    try {
      await writeFile(files.original, data, { flag: 'wx', mode: 0o600 })
      await writeFile(files.preview, preview, { flag: 'wx', mode: 0o600 })
      if (sticker) await writeFile(files.sticker, sticker.data, { flag: 'wx', mode: 0o600 })
      transaction(db, () => {
        const result = db.prepare(`
          INSERT INTO gifs (id, user_id, sha256, filename, size, width, height, duration_ms, title, description,
            tags, vibe, emoji, favorite, search, source, created_at, updated_at, mime_type, kind, sticker_filename, sticker_size)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,sha256) DO NOTHING
        `).run(id, userId, digest, filename, data.length, width, height, durationMs, values.title, values.description,
          JSON.stringify(values.tags), values.vibe, values.emoji, +values.favorite, searchable({ filename, ...values }),
          source ? JSON.stringify(source) : null, now, now, mimeType, values.kind,
          sticker ? stem + '.' + sticker.extension : null, sticker?.data.length ?? 0)
        if (!result.changes) checkDuplicate()
        if (meta.collectionIds?.length) collections.setForFile(userId, id, meta.collectionIds)
      })
    } catch (error) {
      await removeFiles(files)
      throw error
    }
    return find(userId, id)
  }

  function update(userId: string, id: string, changes: z.infer<typeof metadataSchema>) {
    return transaction(db, () => {
      const item = { ...find(userId, id), ...changes }
      if (changes.collectionIds) collections.setForFile(userId, id, changes.collectionIds)
      db.prepare(`UPDATE gifs SET kind=?, title=?, description=?, tags=?, vibe=?, emoji=?, favorite=?, search=?, updated_at=?
        WHERE id=? AND user_id=?`).run(item.kind, item.title, item.description, JSON.stringify(item.tags), item.vibe, item.emoji,
        +item.favorite, searchable(item), new Date().toISOString(), id, userId)
      return find(userId, id)
    })
  }

  async function remove(userId: string, id: string) {
    const item = find(userId, id)
    db.prepare('DELETE FROM gifs WHERE user_id = ? AND id = ?').run(userId, id)
    await removeFiles(paths(item))
  }

  return { find, list, stats, add, update, remove, paths, collections }
}

export type MediaLibrary = ReturnType<typeof createLibrary>
