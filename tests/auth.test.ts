import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { getConfig } from '../server/config.ts'
import { Client, fixture } from './support.ts'

test('Compose defaults, URL validation and registration settings', () => {
  const config = getConfig({ PUBLIC_URL: '', GIF_SOURCES: '', SETUP_CODE: '' })
  assert.equal(config.registrationOpen, false)
  assert.equal(config.origin, '')
  assert.equal(config.maxBytes, 25 * 1024 * 1024)
  assert.throws(() => getConfig({ REGISTRATION_OPEN: 'flase' }), /REGISTRATION_OPEN/)
  assert.throws(() => getConfig({ PUBLIC_URL: 'invalid' }), /PUBLIC_URL/)
  assert.throws(() => getConfig({ SETUP_CODE: 'short' }), /SETUP_CODE/)
  assert.throws(() => getConfig({ GIF_SOURCES: '[{"id":"a","url":"file:///tmp","name":"bad"}]' }), /GIF_SOURCES/)
})

test('closed registration creates exactly one owner and invalidates the first-run code', async t => {
  const { dir, client, app } = await fixture(t, { REGISTRATION_OPEN: 'false' })
  const path = join(dir, 'setup-code')
  const setupCode = (await readFile(path, 'utf8')).trim()
  const state = await client.request('GET', '/session', 200)
  assert.ok(state.json().setupRequired)
  assert.equal(state.body.includes(setupCode), false)
  const creds = { username: 'Лиса', password: 'test-password' }
  await client.request('POST', '/auth/register', 403, creds)
  await client.request('POST', '/auth/register', 403, { ...creds, setupCode: 'not-the-code' })
  const results = await Promise.all(['user1', 'user2'].map(username => app.inject({
    url: '/api/v1/auth/register', method: 'POST', payload: { ...creds, username, setupCode },
  })))
  assert.deepEqual(results.map(r => r.statusCode).sort(), [201, 403])
  assert.equal(existsSync(path), false)
  assert.equal((await client.request('GET', '/session', 200)).json().setupRequired, false)
  await client.request('POST', '/auth/register', 403, { ...creds, setupCode })
})

test('authentication, secure cookie, blocked cross-site writes and logout', async t => {
  const { client, app } = await fixture(t, { PUBLIC_URL: 'https://gifs.example.org/' })
  const a = await client.register('Владелец')
  assert.equal(a.user.username, 'Владелец')
  const password = 'pass-test-123'
  const login = { username: 'владелец', password }
  await client.request('POST', '/auth/register', 409, login)
  const other = new Client(app)
  await other.request('GET', '/gifs', 401)
  await other.request('POST', '/auth/login', 401, { ...login, password: 'wrong-pass' })
  await other.request('POST', '/auth/login', 403, login, { origin: 'https://untrusted.test' })
  const res = await other.request('POST', '/auth/login', 200, login, { origin: 'https://gifs.example.org' })
  assert.equal(res.json().user.id, a.user.id)
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Max-Age=2592000']) assert.ok(String(res.headers['set-cookie']).includes(flag))
  assert.equal(res.headers['cache-control'], 'private, no-store')
  assert.ok(!res.body.includes(password))
  await client.request('POST', '/auth/logout', 403, undefined, { 'sec-fetch-site': 'cross-site' })
  await client.request('GET', '/library', 200)
  await client.request('POST', '/auth/logout', 200)
  await client.request('GET', '/library', 401)
})

test('API keys are scoped to a user and cannot change passwords or create new credentials', async t => {
  const { app, client } = await fixture(t)
  const { user } = await client.register('alex')
  const other = new Client(app)
  await other.register('boris')
  const create = async () => (await client.request('POST', '/tokens', 201, { name: 'Phone' })).json()
  const key = await create()
  assert.equal((await client.request('GET', '/tokens', 200)).body.includes(key.token), false)
  await other.request('DELETE', '/tokens/' + key.id, 404)
  const mobile = new Client(app)
  mobile.headers = { authorization: 'Bearer ' + key.token }
  const me = (await mobile.request('GET', '/session', 200)).json()
  assert.equal(me.user.id, user.id)
  await mobile.request('POST', '/tokens', 403, { name: 'No' })
  await mobile.request('GET', '/tokens', 403)
  await mobile.request('POST', '/auth/password', 403)
  assert.ok((await client.request('GET', '/tokens', 200)).json()[0].lastUsedAt)
  await client.request('DELETE', '/tokens/' + key.id, 204)
  await mobile.request('GET', '/library', 401)
  await client.request('GET', '/library', 401, undefined, { authorization: 'Bearer invalid' })
  const nextKey = await create()
  mobile.headers = { authorization: 'Bearer ' + nextKey.token }
  const change = { currentPassword: 'pass-test-123', newPassword: 'next-pass-123' }
  await client.request('POST', '/auth/password', 403, { ...change, currentPassword: 'wrong-pass' })
  const res = await client.request('POST', '/auth/password', 200, change)
  await client.request('GET', '/library', 401)
  await client.request('GET', '/library', 200, undefined, { cookie: String(res.headers['set-cookie']).split(';')[0]! })
  await mobile.request('GET', '/library', 401)
  await client.request('POST', '/auth/login', 401, { username: 'alex', password: change.currentPassword })
  await client.request('POST', '/auth/login', 200, { username: 'alex', password: change.newPassword })
})

test('local password recovery revokes API keys and browser sessions', async t => {
  const { execFileSync } = await import('node:child_process')
  const { client, dir } = await fixture(t)
  await client.register('recover')
  const token = (await client.request('POST', '/tokens', 201, { name: 'Device' })).json().token
  const output = execFileSync(process.execPath, ['server/reset-password.ts', 'Recover'], {
    encoding: 'utf8', env: { DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const password = output.trim().split('\n').at(-1)
  await client.request('GET', '/library', 401)
  await client.request('GET', '/library', 401, undefined, { authorization: 'Bearer ' + token })
  await client.request('POST', '/auth/login', 200, { username: 'recover', password })
})

test('sign-in throttling does not block reads of the session endpoint', async t => {
  const { client } = await fixture(t)
  for (let i = 0; i < 20; i++) await client.request('POST', '/auth/login', 400, {})
  const response = await client.request('POST', '/auth/login', 429, {})
  assert.equal(response.json().code, 'rate_limit')
  assert.ok(Number(response.headers['retry-after']) > 0)
  await client.request('GET', '/session', 200)
})
