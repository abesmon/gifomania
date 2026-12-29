import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { collectionColors, type Collection, type MembershipChanges } from '../shared/models.ts'
import { normalize } from '../shared/search.ts'
import { requireUser } from './auth.ts'
import { transaction } from './database.ts'
import { HttpError, notFound } from './errors.ts'

const name = z.string().trim().min(1).max(60).regex(/^[^\x00-\x1f\x7f]+$/)
  .transform(s => s.replace(/\s+/g, ' ')).refine(s => normalize(s).length > 0)
const color = z.enum(collectionColors)
const ids = z.uuid().array().max(500).transform(values => [...new Set(values)])
const create = z.object({ name, color: color.default('violet'), itemIds: ids.optional() }).strict()
const edit = z.object({ name, color }).partial().strict().refine(data => data.name || data.color)
const changes = z.object({ add: ids.optional(), remove: ids.optional() }).strict().refine(({ add = [], remove = [] }) => {
  const total = add.length + remove.length
  return total > 0 && total <= 500 && new Set([...add, ...remove]).size === total
}, 'Выберите до 500 файлов. Один файл нельзя одновременно добавить и убрать.')

const select = `SELECT id, name, color, created_at createdAt,
  (SELECT count(*) FROM collection_items WHERE collection_id = collections.id) count
  FROM collections WHERE user_id = ?`

export function createCollections(db: DatabaseSync) {
  function list(user: string) {
    return db.prepare(select + ' ORDER BY name_key').all(user) as Collection[]
  }
  function find(user: string, id: string) {
    const row = db.prepare(select + ' AND id = ?').get(user, id)
    if (!row) throw new HttpError(404, 'collection_not_found', 'Подборка не найдена.')
    return row as Collection
  }
  function uniqueName(user: string, name: string, id: string) {
    const key = normalize(name)
    if (db.prepare('SELECT 1 FROM collections WHERE user_id = ? AND name_key = ? AND id != ?').get(user, key, id)) {
      throw new HttpError(409, 'collection_exists', 'Подборка с таким названием уже есть.')
    }
    return key
  }

  // The caller has checked the collection and started a transaction. Check every
  // file, including removals, before applying a batch across multiple pages.
  function apply(user: string, id: string, { add = [], remove = [] }: MembershipChanges) {
    const all = [...add, ...remove]
    const owned = db.prepare('SELECT count(*) n FROM gifs WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))')
      .get(user, JSON.stringify(all))
    if (owned?.n !== all.length) throw notFound()
    if (add.length) db.prepare(`INSERT OR IGNORE INTO collection_items (collection_id, gif_id)
      SELECT ?, value FROM json_each(?)`).run(id, JSON.stringify(add))
    if (remove.length) db.prepare(`DELETE FROM collection_items
      WHERE collection_id = ? AND gif_id IN (SELECT value FROM json_each(?))`).run(id, JSON.stringify(remove))
  }

  function insert(user: string, input: z.infer<typeof create>) {
    return transaction(db, () => {
      const id = randomUUID()
      const key = uniqueName(user, input.name, id)
      db.prepare('INSERT INTO collections (id,user_id,name,name_key,color,created_at) VALUES (?,?,?,?,?,?)')
        .run(id, user, input.name, key, input.color, new Date().toISOString())
      if (input.itemIds?.length) apply(user, id, { add: input.itemIds })
      return find(user, id)
    })
  }
  function update(user: string, id: string, input: z.infer<typeof edit>) {
    return transaction(db, () => {
      const item = { ...find(user, id), ...input }
      const key = uniqueName(user, item.name, id)
      db.prepare('UPDATE collections SET name=?, name_key=?, color=? WHERE user_id=? AND id=?')
        .run(item.name, key, item.color, user, id)
      return find(user, id)
    })
  }
  function remove(user: string, id: string) {
    if (!db.prepare('DELETE FROM collections WHERE user_id=? AND id=?').run(user, id).changes) throw notFound()
  }
  function changeItems(user: string, id: string, input: MembershipChanges) {
    return transaction(db, () => {
      find(user, id)
      apply(user, id, input)
      return find(user, id)
    })
  }
  // Runs inside the transaction that inserted or updated the owner's file.
  function setForFile(user: string, file: string, collectionIds: string[]) {
    const targets = JSON.stringify(collectionIds)
    const owned = db.prepare('SELECT count(*) n FROM collections WHERE user_id=? AND id IN (SELECT value FROM json_each(?))')
      .get(user, targets)
    if (owned?.n !== collectionIds.length) throw new HttpError(404, 'collection_not_found', 'Подборка не найдена.')
    db.prepare('DELETE FROM collection_items WHERE gif_id=?').run(file)
    db.prepare('INSERT INTO collection_items (collection_id, gif_id) SELECT value, ? FROM json_each(?)').run(file, targets)
  }
  return { list, find, insert, update, remove, changeItems, setForFile }
}

export function registerCollections(app: FastifyInstance, collections: ReturnType<typeof createCollections>) {
  type ById = { Params: { id: string } }
  app.get('/collections', async request => collections.list(requireUser(request).id))
  app.post('/collections', async (request, reply) => {
    const folder = collections.insert(requireUser(request).id, create.parse(request.body))
    return reply.code(201).header('Location', '/api/v1/collections/' + folder.id).send(folder)
  })
  app.get<ById>('/collections/:id', async request => collections.find(requireUser(request).id, request.params.id))
  app.patch<ById>('/collections/:id', async request =>
    collections.update(requireUser(request).id, request.params.id, edit.parse(request.body)))
  app.patch<ById>('/collections/:id/items', async request =>
    collections.changeItems(requireUser(request).id, request.params.id, changes.parse(request.body)))
  app.delete<ById>('/collections/:id', async (request, reply) => {
    collections.remove(requireUser(request).id, request.params.id)
    return reply.code(204).send()
  })
}
