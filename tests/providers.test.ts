import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Client, fixture } from './support.ts'

const original = new Uint8Array(await readFile('public/picks/night.gif'))
const gifResponse = () => new Response(original, { headers: { 'Content-Type': 'image/gif' } })

test('custom providers, allowed origins, auth isolation and one user per result', async t => {
  const provider = {
    id: 'studio', name: 'Studio', url: 'https://example.test/api/search?mode=gif',
    mediaOrigins: ['https://media.example.test'], token: 'integration-secret',
  }
  const { client, app } = await fixture(t, { ENABLE_COMMONS: 'false', GIF_SOURCES: JSON.stringify([provider]) })
  const called: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const url = new URL(input)
    called.push(url.href)
    assert.equal(init.redirect, 'error')
    const auth = new Headers(init.headers).get('authorization')
    if (url.hostname === 'example.test') {
      assert.equal(url.pathname, '/api/search')
      assert.equal(url.searchParams.get('q'), 'Ночь 🌃')
      assert.equal(url.searchParams.get('mode'), 'gif')
      assert.equal(auth, 'Bearer integration-secret')
      return Response.json({ nextOffset: 12, items: [
        { title: 'Ночь', gifUrl: 'https://media.example.test/1.gif', previewUrl: 'https://media.example.test/p.gif',
          width: 380, height: 296, url: 'https://example.test/credits', author: 'Studio' },
        { title: 'Wrong domain', gifUrl: 'https://not-configured.test/something' },
        { title: 'Wrong preview', gifUrl: 'https://media.example.test/something', previewUrl: 'http://elsewhere.test/' },
      ] })
    }
    assert.equal(url.origin, 'https://media.example.test')
    assert.equal(auth, null)
    return gifResponse()
  })
  const path = '/sources/studio'
  const search = path + '/search?q=' + encodeURIComponent('Ночь 🌃')
  await client.request('GET', search, 401)
  assert.equal(called.length, 0)
  const user = await client.register('Alex')
  assert.deepEqual(user.providers, [{ id: 'studio', name: 'Studio' }])
  await client.request('GET', '/sources/commons/search?q=q', 404)
  const page = (await client.request('GET', search, 200)).json()
  assert.equal(page.items.length, 1)
  assert.equal(page.nextOffset, 12)
  const { key } = page.items[0]
  const previewPath = path + '/preview/' + key
  assert.equal(page.items[0].previewUrl, '/api/v1' + previewPath)
  assert.equal((await client.request('GET', previewPath, 200)).rawPayload.compare(original), 0)
  const other = new Client(app)
  await other.register('Bea')
  await other.request('GET', previewPath, 410)
  await other.request('POST', path + '/import', 410, { key })
  await client.request('POST', path + '/import', 400, { url: 'https://elsewhere.test/image.gif' })
  const folder = (await client.request('POST', '/collections', 201, { name: 'Сохранённое' })).json()
  const result = (await client.request('POST', path + '/import', 201, { key, collectionIds: [folder.id] })).json()
  assert.deepEqual(result.collectionIds, [folder.id])
  assert.equal(result.source.name, provider.name)
  assert.equal(result.source.author, 'Studio')
  assert.equal(result.title, 'Ночь')
  assert.equal(called.length, 3)
  await client.request('POST', path + '/import', 409, { key })
})

test('Commons handles busy searches, preserves licensing and imports the original', async t => {
  const { client } = await fixture(t)
  await client.register('a1')
  let searches = 0
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(input)
    if (url.hostname !== 'commons.wikimedia.org') return gifResponse()
    searches++
    assert.match(url.searchParams.get('gsrsearch')!, /cat filemime:gif/)
    if (searches === 1) return Response.json({ error: { code: 'cirrussearch-too-busy-error' } })
    return Response.json({ query: { pages: [{
      index: 1, title: 'File:Night_sky.gif', imageinfo: [{
        url: 'https://upload.wikimedia.org/night.gif', thumburl: 'https://thumb.wikimedia.org/night.gif',
        mime: 'image/gif', size: original.length, descriptionurl: 'https://commons.wikimedia.org/wiki/File:Night_sky.gif',
        width: 380, height: 296,
        extmetadata: {
          Artist: { value: '<a>Artist &amp; Co. &quot;Night&quot; &amp;quot;</a>' },
          LicenseShortName: { value: 'CC0' },
        },
      }],
    }] } })
  })
  const page = (await client.request('GET', '/sources/commons/search?q=cat', 200)).json()
  assert.equal(searches, 2)
  const entry = page.items[0]
  assert.equal(entry.source.author, 'Artist & Co. "Night" &quot;')
  assert.equal(entry.title, 'Night sky')
  const imported = (await client.request('POST', '/sources/commons/import', 201, { key: entry.key })).json()
  assert.deepEqual(imported.source, entry.source)
  assert.equal(imported.size, original.length)
})

test('provider errors do not break local search', async t => {
  const { client } = await fixture(t)
  await client.register('owner')
  t.mock.method(globalThis, 'fetch', async () => new Response('Provider is down', { status: 503 }))
  await client.request('GET', '/sources/commons/search?q=cat', 502)
  await client.request('GET', '/gifs?q=cat', 200)
})

test('Commons photo searches exclude GIF and unsupported formats, custom providers may label a meme', async t => {
  const provider = { id: 'memes', name: 'Мемы', url: 'https://memes.example.test/search' }
  const { client } = await fixture(t, { GIF_SOURCES: JSON.stringify([provider]) })
  await client.register('photos')
  const photo = new Uint8Array(await readFile('public/picks/sauna.jpg'))
  const meme = new Uint8Array(await readFile('public/picks/plan.jpg'))
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(input)
    if (url.hostname === 'commons.wikimedia.org') {
      assert.equal(url.searchParams.get('gsrsearch'), 'zen filetype:bitmap -filemime:gif')
      const pages = ['image/jpeg', 'image/gif', 'image/svg+xml', 'image/tiff'].map((mime, index) => ({
        index, title: 'File:On_vacation.JPG', imageinfo: [{
          url: 'https://upload.wikimedia.org/a.jpg', mime, size: photo.length, descriptionurl: 'https://commons.wikimedia.org/wiki/File:a.jpg',
          width: 1024, height: 768,
        }],
      }))
      return Response.json({ query: { pages } })
    }
    if (url.hostname === 'upload.wikimedia.org') return new Response(photo)
    if (url.pathname === '/search') return Response.json({ items: [
      { title: 'Отдых', kind: 'meme', mediaUrl: 'https://memes.example.test/a.jpg' },
      { title: 'Blocked', mediaUrl: 'https://other.example.test/a.jpg' },
    ] })
    return new Response(meme)
  })
  await client.request('GET', '/sources/commons/search?q=zen&media=other', 400)
  for (const [path, kind, title, data] of [
    ['/sources/commons', 'image', 'On vacation', photo],
    ['/sources/memes', 'meme', 'Отдых', meme],
  ] as const) {
    const query = path + '/search?q=zen' + (kind === 'image' ? '&media=image' : '')
    const results = (await client.request('GET', query, 200)).json().items
    assert.equal(results.length, 1)
    const { key } = results[0]
    const preview = await client.request('GET', path + '/preview/' + key, 200)
    assert.equal(preview.headers['content-type'], 'image/jpeg')
    assert.equal(preview.rawPayload.compare(data), 0)
    const saved = (await client.request('POST', path + '/import', 201, { key })).json()
    assert.equal(saved.title, title)
    assert.equal(saved.kind, kind)
    assert.equal(saved.mimeType, 'image/jpeg')
    assert.equal(saved.size, data.length)
  }
})
