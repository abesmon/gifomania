import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import type { Reaction } from '../shared/models.ts'
import { tgsFixture } from './sticker.ts'
import { Client, fixture } from './support.ts'

function webm(seconds = 1, size = '144x256') {
  return execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    'testsrc2=duration=' + seconds + ':size=' + size + ':rate=10,format=yuva420p,colorchannelmixer=aa=0.5',
    '-c:v', 'libvpx-vp9', '-threads', '1', '-pix_fmt', 'yuva420p', '-an', '-f', 'webm', 'pipe:1',
  ])
}

test('TGS and VP9 WebM have transparent looping WebP copies, private exact sources and static thumbnails', async t => {
  const { client, app, dir } = await fixture(t)
  await client.register('owner')
  const other = new Client(app)
  await other.register('other')
  for (const [ext, bytes] of [['tgs', tgsFixture()], ['webm', webm()]] as const) {
    const filename = 'Круг.' + ext
    const item: Reaction = await client.upload(bytes, 201, filename)
    assert.equal(item.kind, 'sticker')
    assert.equal(item.mimeType, 'image/webp')
    assert.equal(item.filename, 'Круг.webp')
    assert.equal(item.durationMs, 1000)
    const base = '/gifs/' + item.id
    assert.deepEqual(item.stickerFile, { filename, size: bytes.length, url: '/api/v1' + base + '/sticker' })
    const source = await client.request('GET', base + '/sticker', 200)
    assert.deepEqual(source.rawPayload, bytes)
    assert.match(String(source.headers['content-disposition']), /^attachment/)
    await other.request('GET', base + '/sticker', 404)
    await new Client(app).request('GET', base + '/sticker', 401)
    const displayed = await client.request('GET', base + '/original.webp', 200)
    const media = await sharp(displayed.rawPayload).metadata()
    assert.equal(media.hasAlpha, true)
    assert.equal(media.loop, 0)
    assert.ok(media.pages! > 1)
    const thumb = await client.request('GET', base + '/preview.webp', 200)
    const preview = await sharp(thumb.rawPayload).metadata()
    assert.equal(preview.hasAlpha, true)
    assert.equal(preview.pages ?? 1, 1)
    if (ext === 'webm') {
      const alpha = await sharp(displayed.rawPayload).extractChannel('alpha').raw().toBuffer()
      assert.equal(alpha[0], 0)
      // VP9 quantization and scaling may shift a half-opaque sample by a few levels.
      assert.ok(Math.abs(alpha[256 * 512 + 256]! - 128) <= 4)
    }
    assert.equal((await client.request('GET', '/library', 200)).json().bytes, item.size + bytes.length)
    assert.equal((await client.upload(bytes, 409, 'other.' + ext)).existing.id, item.id)
    await client.request('DELETE', base, 204)
    await client.request('GET', base + '/sticker', 404)
    assert.deepEqual(await readdir(join(dir, 'files')), [])
  }
})

test('invalid, oversized, external or overlong stickers are rejected without saving a partial file', async t => {
  const { client, dir } = await fixture(t)
  await client.register('tester')
  for (const data of [tgsFixture({ assets: [{ p: 'remote.png' }] }), tgsFixture({ layers: [] }),
    tgsFixture({ op: 91 }), tgsFixture({ w: 2048 }), tgsFixture().subarray(0, 36),
    webm(3.2), webm(0.5, '600x100')]) {
    assert.equal((await client.upload(data, 422)).code, 'invalid_sticker')
  }
  assert.equal((await client.upload(Buffer.concat([tgsFixture(), Buffer.alloc(1048576)]), 413)).code, 'file_too_large')
  assert.deepEqual(await readdir(join(dir, 'files')), [])
})
