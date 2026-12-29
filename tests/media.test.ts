import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import type { Reaction } from '../shared/models.ts'
import { Client, fixture } from './support.ts'

const photo = () => sharp({ create: { width: 120, height: 60, channels: 4, background: '#e06a53' } })
const pathOf = (url: string) => url.slice('/api/v1'.length)

test('JPEG orientation, opaque RGBA, AVIF and real transparency are detected from bytes, independent of filename', async t => {
  const { client, app, dir } = await fixture(t)
  await client.register('alice')
  const other = new Client(app)
  await other.register('bob')
  const files = [
    [await photo().withMetadata({ orientation: 6 }).jpeg().toBuffer(), 'image/jpeg', 'jpg', 'image', 60, 120],
    [await photo().png().toBuffer(), 'image/png', 'png', 'image', 120, 60],
    [await photo().avif().toBuffer(), 'image/avif', 'avif', 'image', 120, 60],
    [await photo().webp().toBuffer(), 'image/webp', 'webp', 'image', 120, 60],
    [await readFile('public/picks/deadlines.png'), 'image/png', 'png', 'sticker', 512, 512],
    [await readFile('public/picks/approved.webp'), 'image/webp', 'webp', 'sticker', 512, 512],
  ] as const
  for (const [bytes, mime, ext, kind, width, height] of files) {
    const item: Reaction = await client.upload(bytes, 201, 'Тест.gif')
    assert.equal(item.mimeType, mime)
    assert.equal(item.kind, kind)
    assert.equal(item.filename, 'Тест.' + ext)
    assert.equal(item.width, width)
    assert.equal(item.height, height)
    assert.equal(item.durationMs, 0)
    assert.equal(item.stickerFile, null)
    const base = '/gifs/' + item.id
    const path = base + '/original.' + ext
    assert.equal(pathOf(item.fileUrl), path)
    const result = await client.request('GET', path, 200)
    assert.equal(result.headers['content-type'], mime)
    assert.equal(result.headers['cache-control'], 'private, no-store')
    assert.deepEqual(result.rawPayload, bytes)
    const thumb = await client.request('GET', pathOf(item.previewUrl), 200)
    const preview = await sharp(thumb.rawPayload).metadata()
    assert.deepEqual([preview.width, preview.height, preview.format, preview.hasAlpha], [width, height, 'webp', kind === 'sticker'])
    await client.request('GET', base + '/original.gif', 404)
    await client.request('GET', base + '/sticker', 404)
    await other.request('GET', path, 404)
    assert.equal((await client.upload(bytes, 409, 'rename.jpg', { kind: 'meme' })).existing.id, item.id)
    await client.request('DELETE', base, 204)
  }
  assert.deepEqual(await readdir(join(dir, 'files')), [])
})

test('kind is editable metadata, filters combine with search, transfer paths follow actual formats', async t => {
  const { client, app } = await fixture(t)
  await client.register('author')
  const guest = new Client(app)
  const data = await readFile('public/picks/coffee.jpg')
  const item: Reaction = await client.upload(data, 201, 'Сова.jpeg', {
    kind: 'meme', tags: ['кофе'], description: 'Утро', vibe: 'Жиза', emoji: '☕', favorite: true,
  })
  const base = '/gifs/' + item.id
  const count = async (kind: string) => (await client.request('GET', '/gifs?' + new URLSearchParams({
    q: 'утро ☕', tag: 'КОФЕ', kind, vibe: 'жиза', favorite: 'true',
  }), 200)).json().total
  assert.equal(item.kind, 'meme')
  assert.equal(await count('meme'), 1)
  assert.equal(await count('image'), 0)
  await client.request('GET', '/gifs?kind=invalid', 400)
  await client.request('PATCH', base, 400, { kind: 'invalid' })
  await client.upload(data, 400, 'bad.jpg', { kind: 'invalid' })
  const moved = (await client.request('PATCH', base, 200, { kind: 'image' })).json<Reaction>()
  assert.equal(moved.fileUrl, item.fileUrl)
  assert.equal(moved.mimeType, 'image/jpeg')
  assert.equal(await count('meme'), 0)
  assert.equal(await count('image'), 1)
  const key = '1c'.repeat(32)
  const url = '/transfers/' + key + '/original.'
  await guest.request('GET', pathOf(item.fileUrl), 401)
  await client.request('POST', base + '/transfer', 201, { key })
  await guest.request('GET', url + 'gif', 404)
  const transfer = await guest.request('GET', url + 'jpg', 200)
  assert.equal(transfer.headers['content-type'], 'image/jpeg')
  assert.deepEqual(transfer.rawPayload, data)
})

test('animated WebP and APNG keep movement, timing and the unchanged original', async t => {
  const { client, dir } = await fixture(t)
  await client.register('motion')
  const webp = await sharp('public/picks/sunset.gif', { animated: true }).webp().toBuffer()
  const apng = join(dir, 'motion.png')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=80x60:rate=10:duration=1', '-f', 'apng', apng])
  for (const [bytes, name, ms] of [[webp, 'motion.webp', 3200], [await readFile(apng), 'motion.png', 1000]] as const) {
    const item: Reaction = await client.upload(bytes, 201, name)
    assert.equal(item.kind, 'gif')
    assert.equal(item.durationMs, ms)
    assert.deepEqual((await client.request('GET', pathOf(item.fileUrl), 200)).rawPayload, bytes)
    const preview = await client.request('GET', pathOf(item.previewUrl), 200)
    assert.equal((await sharp(preview.rawPayload).metadata()).pages ?? 1, 1)
  }
})

test('unsupported vectors, truncated images and excessive dimensions leave no originals or thumbnails', async t => {
  const { client, dir } = await fixture(t)
  await client.register('invalid')
  for (const file of [await photo().jpeg().toBuffer(), await photo().webp().toBuffer(), await photo().png().toBuffer(),
    await photo().avif().toBuffer()]) {
    const result = await client.upload(file.subarray(0, file.length / 2), 422, 'broken.png')
    assert.equal(result.code, 'invalid_image')
  }
  const wide = await sharp({ create: { width: 17000, height: 2, channels: 3, background: 'yellow' } }).png().toBuffer()
  assert.equal((await client.upload(wide, 422)).code, 'too_many_pixels')
  assert.equal((await client.upload(await readFile('public/mark.svg'), 422, 'photo.jpg')).code, 'unsupported_media')
  assert.deepEqual(await readdir(join(dir, 'files')), [])
})
