// Only the debug app and debug test APKs are used. The user's active keyboard,
// clipboard, media directory and any configured Gifomania server are untouched.
import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildApp } from '../server/app.ts'
import { getConfig } from '../server/config.ts'

const serial = process.argv[2]
if (!serial) throw new Error('Pass the device ID from adb devices')
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8' }).trim()
const dir = await mkdtemp(join(tmpdir(), 'gifomania-device-'))
const setupCode = randomBytes(24).toString('hex')
const password = randomBytes(24).toString('hex')
const app = await buildApp(getConfig({
  DATA_DIR: dir, STATIC_FILES: 'false', ENABLE_COMMONS: 'false', SETUP_CODE: setupCode,
}))
let port
try {
  const user = await app.inject({
    method: 'POST', url: '/api/v1/auth/register', payload: { username: 'android', password, setupCode },
  })
  const cookie = user.headers['set-cookie'].split(';')[0]
  const post = async (route, payload) => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/' + route, headers: { cookie }, payload })
    if (res.statusCode !== 201) throw new Error('Failed to create fixture for ' + route)
    return res.json()
  }
  const { token } = await post('tokens', { name: 'test' })
  const args = ['-e', 'fixturePassword', password, '-e', 'fixtureKey', token]
  if (process.argv.includes('--fresh-ui')) args.push('-e', 'freshUi', 'true')
  for (const pick of ['cat', 'coffee', 'approved', 'horizon']) {
    const image = await post('picks/' + pick)
    const bytes = await readFile(new URL('../public/picks/' + image.filename, import.meta.url))
    args.push('-e', 'sha_' + pick, createHash('sha256').update(bytes).digest('hex'))
    if (pick === 'cat') await post('collections', { name: 'В чат', itemIds: [image.id] })
  }
  await app.listen({ host: '127.0.0.1', port: 0 })
  port = adb('reverse', 'tcp:0', 'tcp:' + app.server.address().port)
  if (!/^\d+$/.test(port)) throw new Error('ADB did not allocate a port')
  const run = await promisify(execFile)('adb', [
    '-s', serial, 'shell', 'am', 'instrument', '-w', '-r', ...args, '-e', 'fixturePort', port,
    'io.github.abesmon.gifomania.debug.test/androidx.test.runner.AndroidJUnitRunner',
  ], { timeout: 90_000 }).catch(error => {
    // Do not include the generated session credentials from the ADB command in logs.
    if (error.killed) adb('shell', 'am', 'force-stop', 'io.github.abesmon.gifomania.debug')
    throw new Error(error.killed ? 'Android test timed out' : 'Android test failed to start')
  })
  console.log(run.stdout)
  if (!/OK \(2 tests\)/.test(run.stdout) || run.stdout.includes('INSTRUMENTATION_STATUS_CODE: -3')) process.exitCode = 1
} finally {
  if (/^\d+$/.test(port)) {
    try { adb('reverse', '--remove', 'tcp:' + port) } catch { process.exitCode = 1 }
  }
  await app.close()
  await rm(dir, { recursive: true, force: true })
}
