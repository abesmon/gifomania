import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { TestContext } from 'node:test'
import type { FastifyInstance, HTTPMethods } from 'fastify'
import { buildApp } from '../server/app.ts'
import { getConfig } from '../server/config.ts'

export async function fixture(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'gifomania-test-'))
  const config = getConfig({ DATA_DIR: dir, STATIC_FILES: 'false', REGISTRATION_OPEN: 'true', ...env })
  const app = await buildApp(config)
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, app, config, client: new Client(app) }
}

export class Client {
  app: FastifyInstance
  headers: Record<string, string> = {}
  constructor(app: FastifyInstance) { this.app = app }

  async request(method: HTTPMethods, path: string, status: number, payload?: object, headers?: Record<string, string>) {
    const response = await this.app.inject({
      method, url: '/api/v1' + path, payload, headers: { ...this.headers, ...headers },
    })
    if (response.statusCode !== status) {
      assert.fail(method + ' ' + path + ' returned ' + response.statusCode + ', expected ' + status + ' ' + response.body.slice(0, 200))
    }
    return response
  }

  async register(username: string, setupCode?: string) {
    const res = await this.request('POST', '/auth/register', 201, { username, password: 'pass-test-123', setupCode })
    this.headers = { cookie: String(res.headers['set-cookie']).split(';')[0]! }
    return res.json()
  }

  async upload(data: Buffer, status = 201, name = 'отпуск.gif', metadata?: object | string, headers?: Record<string, string>) {
    const form = new FormData()
    const type = /\.mp4$/i.test(name) ? 'video/mp4' : 'image/gif'
    form.append('file', new Blob([new Uint8Array(data)], { type }), name)
    if (metadata) form.append('metadata', typeof metadata === 'string' ? metadata : JSON.stringify(metadata))
    const body = new Request('http://localhost/', { method: 'POST', body: form })
    const res = await this.request('POST', '/gifs', status, Buffer.from(await body.arrayBuffer()),
      { 'content-type': body.headers.get('content-type')!, ...headers })
    return res.json()
  }
}
