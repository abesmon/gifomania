import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import sharp from 'sharp'
import { getConfig } from '../server/config.ts'
import { Client, fixture } from './support.ts'
import { videoFixture } from './video.ts'

test('MP4 becomes a looped GIF with original metadata, private preview, search and duplicate detection', async t => {
  const { dir, client, app } = await fixture(t)
  const session = await client.register('owner')
  assert.equal(session.maxVideoBytes, 100 * 1024 * 1024)
  assert.equal(session.maxVideoSeconds, 60)
  const clip = videoFixture(dir, 1.2)
  const gif = await client.upload(clip, 201, 'Радость.MP4', { tags: ['праздник'], emoji: '🥳', favorite: true })
  assert.equal(gif.filename, 'Радость.gif')
  assert.equal(gif.title, 'Радость')
  assert.equal(gif.favorite, true)
  assert.deepEqual(gif.tags, ['праздник'])
  assert.equal(gif.emoji, '🥳')
  assert.equal(gif.width, 160)
  assert.equal(gif.height, 90)
  assert.ok(Math.abs(gif.durationMs - 1200) < 140)
  const original = await client.request('GET', '/gifs/' + gif.id + '/original.gif', 200)
  assert.equal(original.headers['content-type'], 'image/gif')
  assert.equal(original.rawPayload.length, gif.size)
  const media = await sharp(original.rawPayload, { animated: true }).metadata()
  assert.equal(media.format, 'gif')
  assert.ok(media.pages! > 10)
  assert.equal(media.loop, 0)
  const preview = await client.request('GET', '/gifs/' + gif.id + '/preview.webp', 200)
  assert.equal((await sharp(preview.rawPayload).metadata()).format, 'webp')
  await new Client(app).request('GET', '/gifs/' + gif.id + '/preview.webp', 401)
  const duplicate = await client.upload(clip, 409, 'другое имя.gif')
  assert.equal(duplicate.existing.id, gif.id)
  assert.equal((await client.upload(original.rawPayload, 409)).existing.id, gif.id)
  assert.equal((await client.request('GET', '/gifs?q=' + encodeURIComponent('радость 🥳'), 200)).json().total, 1)
  assert.deepEqual((await readdir(join(dir, 'files'))).sort(), [gif.id + '.gif', gif.id + '.webp'])
})

test('oversized, invalid, audio-only and too long MP4s do not create partial GIFs', async t => {
  const { client, dir } = await fixture(t, { MAX_VIDEO_SECONDS: '1', MAX_VIDEO_MB: '1' })
  await client.register('invalid')
  const clip = videoFixture(dir, 2)
  assert.equal((await client.upload(clip, 422, 'long.mp4')).code, 'video_too_long')
  assert.equal((await client.upload(Buffer.concat([clip, Buffer.alloc(1048576)]), 413, 'big.mp4')).code, 'file_too_large')
  assert.equal((await client.upload(clip.subarray(0, 300), 422, 'cut.mp4')).code, 'invalid_video')
  assert.equal((await client.upload(Buffer.from('not a video'), 422, 'bad.mp4')).code, 'unsupported_media')
  const audio = execFileSync('ffmpeg', [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '0.2', '-c:a', 'aac',
    '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
  ])
  assert.equal((await client.upload(audio, 422, 'empty.mp4')).code, 'invalid_video')
  assert.deepEqual(await readdir(join(dir, 'files')), [])
  assert.throws(() => getConfig({ MAX_VIDEO_SECONDS: '0' }), /MAX_VIDEO_SECONDS/)
  assert.throws(() => getConfig({ MAX_VIDEO_MB: '260' }), /MAX_VIDEO_MB/)
})

test('only the owner can see live MP4 progress, and completed requests leave no progress entries', async t => {
  const { dir, app, client } = await fixture(t)
  const other = new Client(app)
  await client.register('one')
  const id = 'a'.repeat(32)
  const path = '/uploads/' + id
  const headers = { 'X-Upload-Id': id }
  await other.request('GET', path, 401)
  await other.register('two')
  await client.request('GET', '/uploads/bad-id', 400)
  await client.request('GET', path, 204)
  await client.upload(Buffer.from('bad'), 400, 'bad.mp4', undefined, { 'X-Upload-Id': 'wrong' })
  const clip = videoFixture(dir, 4, '640x360')
  let done = false
  const uploading = client.upload(clip, 201, 'clip.mp4', undefined, headers).finally(() => { done = true })
  const percentages: number[] = []
  while (!done) {
    await wait(35)
    const res = await app.inject({ url: '/api/v1' + path, headers: client.headers })
    if (res.statusCode === 204) continue
    assert.equal(res.statusCode, 200)
    const { stage, percent } = res.json()
    if (stage === 'converting') {
      assert.ok(percent >= 0 && percent < 100)
      if (!percentages.length) {
        await other.request('GET', path, 204)
        await client.upload(clip, 409, 'clip.mp4', undefined, headers)
      }
      percentages.push(percent)
    }
  }
  await uploading
  assert.ok(percentages.length > 0)
  assert.deepEqual(percentages, [...percentages].sort((a, b) => a - b))
  await client.request('GET', path, 204)
  await client.upload(clip.subarray(0, 32), 422, 'error.mp4', undefined, headers)
  await client.request('GET', path, 204)
})

test('high-motion MP4 fits the GIF size budget without clipping the end or stretching portrait video', async t => {
  const { dir, client } = await fixture(t, { MAX_FILE_MB: '1' })
  await client.register('portrait')
  const path = join(dir, 'vertical.mp4')
  execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=270x480:rate=24',
    '-vf', 'noise=alls=70:allf=t+u:all_seed=123', '-t', '2.5', '-threads', '2', '-c:v', 'mpeg4', '-q:v', '3', '-y', path,
  ])
  const data = await readFile(path)
  assert.ok(data.length > 1048576)
  const gif = await client.upload(data, 201, 'vertical.mp4')
  assert.ok(gif.size <= 1048576)
  assert.ok(gif.width < 270 && gif.height < 480)
  assert.ok(Math.abs(gif.width / gif.height - 9 / 16) < 0.01)
  assert.ok(Math.abs(gif.durationMs - 2500) < 100, String(gif.durationMs))
  const original = await client.request('GET', '/gifs/' + gif.id + '/original.gif', 200)
  assert.ok((await sharp(original.rawPayload).metadata()).pages! >= 37)
})
