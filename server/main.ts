import { buildApp } from './app.ts'
import { getConfig } from './config.ts'

process.umask(0o077)
const config = getConfig(process.env)
const app = await buildApp(config, true)
await app.listen({ host: config.host, port: config.port })

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void app.close())
}
