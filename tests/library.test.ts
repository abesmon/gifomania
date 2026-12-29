import { strict as assert } from 'node:assert'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import sharp from 'sharp'
import type { Reaction, Pick } from '../shared/models.ts'
import { openDatabase } from '../server/database.ts'
import { Client, fixture } from './support.ts'

const gif = await readFile('public/picks/sunset.gif')

test('upgrading a populated v1 database keeps sessions, files, favorites and IDs across restarts', async t => {
  const { client, dir } = await fixture(t)
  await client.register('legacy')
  const item = await client.upload(gif, 201, 'закат.gif', { tags: ['вечер'], emoji: '🌇', favorite: true })
  // Recreate exactly the previous schema on the disposable test volume.
  const legacy = new DatabaseSync(join(dir, 'gifomania.sqlite'))
  try {
    legacy.exec(`
      DROP TABLE collection_items;
      DROP TABLE collections;
      DROP INDEX gifs_kind;
      ALTER TABLE gifs DROP COLUMN mime_type;
      ALTER TABLE gifs DROP COLUMN kind;
      ALTER TABLE gifs DROP COLUMN sticker_filename;
      ALTER TABLE gifs DROP COLUMN sticker_size;
      PRAGMA user_version = 1;
    `)
  } finally { legacy.close() }
  for (let restart = 0; restart < 2; restart++) {
    const db = openDatabase(dir)
    db.close()
    const page = (await client.request('GET', '/gifs?kind=gif&favorite=true', 200)).json()
    assert.deepEqual(page.items, [item])
    const file = await client.request('GET', '/gifs/' + item.id + '/original.gif', 200)
    assert.deepEqual(file.rawPayload, gif)
    assert.equal((await client.upload(gif, 409)).existing.id, item.id)
  }
})

test('uploads are private, verbatim and deduplicated independently per account', async t => {
  const { client, app, dir } = await fixture(t)
  await client.register('alice')
  const second = new Client(app)
  const data = await client.upload(gif, 201, 'Утро и вечер.gif', { description: 'На крыше', tags: ['#Кот', 'кот', 'Крыша'] })
  assert.equal(data.filename, 'Утро и вечер.gif')
  assert.deepEqual(data.tags, ['Кот', 'Крыша'])
  assert.ok(data.durationMs > 0)
  assert.equal(data.size, gif.length)
  const copy = await client.upload(gif, 409, 'a-new-name.gif')
  assert.equal(copy.code, 'duplicate')
  assert.deepEqual(copy.existing, data)
  const base = '/gifs/' + data.id
  const file = base + '/original.gif'
  const preview = base + '/preview.webp'
  const media = await client.request('GET', file, 200)
  assert.deepEqual(media.rawPayload, gif)
  assert.equal(media.headers['content-type'], 'image/gif')
  assert.match(String(media.headers['content-disposition']), /inline.*filename\*=UTF-8''/)
  assert.match(String((await client.request('GET', file + '?download=1', 200)).headers['content-disposition']), /^attachment/)
  const thumb = await client.request('GET', preview, 200)
  assert.equal((await sharp(thumb.rawPayload).metadata()).format, 'webp')
  for (const path of [base, preview, file]) await second.request('GET', path, 401)
  await second.register('bob')
  for (const path of [base, preview, file]) await second.request('GET', path, 404)
  await second.request('DELETE', base, 404)
  await second.request('PATCH', base, 404, { favorite: true })
  assert.equal((await second.request('GET', '/library', 200)).json().total, 0)
  assert.notEqual((await second.upload(gif)).id, data.id)
  await client.request('DELETE', base, 204)
  await client.request('GET', file, 404)
  assert.equal((await readdir(join(dir, 'files'))).length, 2)
  await client.upload(gif)
})

test('search and filtering cover Russian, emoji, tags, filename, favorite, ordering and pagination', async t => {
  const { client } = await fixture(t)
  await client.register('owner')
  const item = await client.upload(gif, 201, 'note.gif')
  const edit = { title: 'Вечер', description: 'Уютная крыша', vibe: 'Сон', emoji: '🌙😻❤️', favorite: true, tags: ['ёлка', 'кот'] }
  const changed = await client.request('PATCH', '/gifs/' + item.id, 200, edit)
  assert.equal(changed.json().description, edit.description)
  const another = (await client.request('POST', '/picks/cat', 201)).json()
  const query = async (params: Record<string,string>) => (await client.request('GET', '/gifs?' + new URLSearchParams(params), 200)).json()
  for (const q of ['УЮТНАЯ кот', 'вечер', '🌙', 'сон', 'NOTE.gif', '#ЕЛКА', '❤', '😻 крыша']) {
    const page = await query({ q })
    assert.equal(page.total, 1, q)
    assert.equal(page.items[0].id, item.id)
  }
  for (const q of ['%', '_', 'кот вечер смешно', 'небылица']) assert.equal((await query({ q })).total, 0, q)
  assert.equal((await query({ tag: 'елка', favorite: 'true', vibe: 'СОН' })).total, 1)
  assert.equal((await query({ tag: 'ёл' })).total, 0)
  assert.equal((await query({ favorite: 'false' })).items[0].id, another.id)
  assert.equal((await query({ sort: 'oldest', limit: '1' })).items[0].id, item.id)
  const page = await query({ sort: 'newest', limit: '1', offset: '1' })
  assert.equal(page.total, 2)
  assert.equal(page.items.length, 1)
  assert.equal(page.items[0].id, item.id)
  const stats = (await client.request('GET', '/library', 200)).json()
  assert.equal(stats.favorites, 1)
  assert.equal(stats.bytes, another.size + gif.length)
  assert.ok(stats.tags.some((t: { name: string }) => t.name === 'ёлка'))
  await client.request('GET', '/gifs?limit=120', 400)
  await client.request('GET', '/gifs?sort=bad', 400)
  await client.request('PATCH', '/gifs/' + item.id, 400, { user_id: 'other' })
  await client.request('PATCH', '/gifs/' + item.id, 400, { tags: Array.from({ length: 40 }, () => 'a') })
  await client.request('PATCH', '/gifs/' + item.id, 200, { tags: [], favorite: false })
  assert.equal((await query({ q: 'ёлка' })).total, 0)
})

test('common Russian noun endings work in free text while tag and vibe filters stay exact', async t => {
  const { client } = await fixture(t)
  await client.register('search')
  await client.request('POST', '/picks/cat', 201)
  for (const q of ['клавиатура', 'НАУШНИКИ', 'котиков', 'работу', '😼 клавиатурой']) {
    const page = await client.request('GET', '/gifs?' + new URLSearchParams({ q }), 200)
    assert.equal(page.json().total, 1, q)
  }
  for (const params of ['tag=котиков', 'vibe=Жизу', 'q=клавиатура.gif']) {
    const page = await client.request('GET', '/gifs?' + new URLSearchParams(params), 200)
    assert.equal(page.json().total, 0, params)
  }
})

test('corrupt, unsupported and oversize uploads leave no files', async t => {
  const { client, dir } = await fixture(t, { MAX_FILE_MB: '1' })
  await client.register('one')
  await client.upload(Buffer.from('not a gif'), 422)
  await client.upload(Buffer.from('GIF89a;'), 422)
  await client.upload(gif.subarray(0, 1200), 422)
  await client.upload(gif.subarray(0, -1), 422)
  await client.upload(Buffer.alloc(1048577), 413)
  await client.upload(gif, 400, 'bad.gif', '{')
  await client.upload(gif, 400, 'bad.gif', { favorite: 'yes' })
  await client.request('POST', '/gifs', 415, {})
  await client.request('POST', '/picks/no-such-pick', 404)
  assert.deepEqual(await readdir(join(dir, 'files')), [])
  assert.equal((await client.request('GET', '/library', 200)).json().total, 0)
})

test('camera metadata after the trailer is accepted and preserved', async t => {
  const { client } = await fixture(t)
  await client.register('mobile')
  const cameraFile = Buffer.concat([gif, Buffer.from('SEFH\0\0\0\0SEFT')])
  const added = await client.upload(cameraFile)
  const result = await client.request('GET', '/gifs/' + added.id + '/original.gif', 200)
  assert.deepEqual(result.rawPayload, cameraFile)
})

test('the configured size limit includes the exact last byte', async t => {
  const { client, config } = await fixture(t, { MAX_FILE_MB: '1' })
  await client.register('limit')
  const exact = Buffer.concat([gif, Buffer.alloc(config.maxBytes - gif.length)])
  assert.equal((await client.upload(exact)).size, config.maxBytes)
  await client.upload(Buffer.concat([exact, Buffer.from([0])]), 413)
  assert.equal((await client.request('GET', '/library', 200)).json().total, 1)
})

test('simultaneous duplicate imports leave a single row and pair of files', async t => {
  const { app, client, dir } = await fixture(t)
  await client.register('one')
  const responses = await Promise.all(Array.from({ length: 4 }, () => app.inject({
    url: '/api/v1/picks/sunset', method: 'POST', headers: client.headers,
  })))
  assert.deepEqual(responses.map(r => r.statusCode).sort(), [201, 409, 409, 409])
  const ids = responses.map(r => r.json().id ?? r.json().existing.id)
  assert.equal(new Set(ids).size, 1)
  assert.equal((await readdir(join(dir, 'files'))).length, 2)
})

test('bundled artwork is opt-in and supplies all four categories with accurate metadata', async t => {
  const { client } = await fixture(t)
  const picks = JSON.parse(await readFile('public/picks/index.json', 'utf8')) as Pick[]
  assert.deepEqual(new Set(picks.map(p => p.kind)), new Set(['gif', 'image', 'meme', 'sticker']))
  await client.register('user')
  assert.equal((await client.request('GET', '/library', 200)).json().total, 0)
  for (const pick of picks) {
    const item = (await client.request('POST', '/picks/' + pick.id, 201)).json<Reaction>()
    assert.equal(item.filename, pick.filename)
    assert.equal(item.width, pick.width)
    assert.equal(item.height, pick.height)
    assert.equal(item.durationMs, pick.durationMs)
    assert.equal(item.kind, pick.kind)
    assert.equal(item.mimeType, pick.mimeType)
    assert.equal(item.durationMs > 0, item.kind === 'gif')
    assert.equal(item.size, pick.size)
    const original = await client.request('GET', item.fileUrl.slice('/api/v1'.length), 200)
    assert.equal(original.headers['content-type'], item.mimeType)
    assert.deepEqual(original.rawPayload, await readFile('public' + pick.fileUrl))
    assert.equal((await sharp('public' + pick.previewUrl).metadata()).format, 'webp')
  }
})

test('optional transfer links require an owner session and expire on timeout, deletion or logout', async t => {
  const { app, client } = await fixture(t)
  const guest = new Client(app)
  const other = new Client(app)
  await client.register('owner')
  await other.register('other')
  const gif = (await client.request('POST', '/picks/night', 201)).json<Reaction>()
  const apiKey = (await client.request('POST', '/tokens', 201, { name: 'tablet' })).json().token
  const issue = '/gifs/' + gif.id + '/transfer'
  const path = (key: string) => '/transfers/' + key + '/original.gif'
  const key = 'ab'.repeat(32)
  await guest.request('POST', issue, 401, { key })
  await other.request('POST', issue, 404, { key })
  await client.request('POST', issue, 403, { key }, { authorization: 'Bearer ' + apiKey })
  await client.request('POST', issue, 400, { key: 'short' })
  await guest.request('GET', path(key), 404)
  await client.request('POST', issue, 201, { key })
  await client.request('POST', issue, 409, { key })
  const result = await guest.request('GET', path(key), 200)
  assert.equal(result.headers['cache-control'], 'private, no-store')
  assert.deepEqual(result.rawPayload, await readFile('public/picks/night.gif'))
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(120001)
  await guest.request('GET', path(key), 404)
  const key2 = 'cd'.repeat(32)
  await client.request('POST', issue, 201, { key: key2 })
  await guest.request('GET', path(key2), 200)
  await client.request('DELETE', '/gifs/' + gif.id, 204)
  await guest.request('GET', path(key2), 404)
  const next = (await client.request('POST', '/picks/sunset', 201)).json<Reaction>()
  const key3 = 'ef'.repeat(32)
  await client.request('POST', '/gifs/' + next.id + '/transfer', 201, { key: key3 })
  await guest.request('GET', path(key3), 200)
  await client.request('POST', '/auth/logout', 200)
  await guest.request('GET', path(key3), 404)
})
