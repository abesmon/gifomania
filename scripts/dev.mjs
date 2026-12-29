import { spawn } from 'node:child_process'
import { createServer } from 'vite'
import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'

if (existsSync('.env')) loadEnvFile()
const vite = await createServer()
await vite.listen()
vite.printUrls()
const api = spawn(process.execPath, ['--watch', 'server/main.ts'], {
  stdio: 'inherit',
  env: { ...process.env, STATIC_FILES: 'false', HOST: '127.0.0.1', PORT: '3001', PUBLIC_URL: '' },
})
for (const name of ['SIGINT', 'SIGTERM']) {
  process.once(name, () => api.kill('SIGTERM'))
}
api.once('exit', async (code) => {
  await vite.close()
  process.exitCode = code ?? 0
})
