import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { hashPassword, nameKey, replacePassword } from './auth.ts'
import { openDatabase } from './database.ts'

const username = process.argv[2]?.trim()
const dataDir = resolve(process.env.DATA_DIR || 'data')
if (!username || process.argv.length !== 3) {
  console.error('Укажите логин в команде, например node server/reset-password.ts alex')
  process.exitCode = 1
} else if (!existsSync(join(dataDir, 'gifomania.sqlite'))) {
  console.error('База не найдена. Проверьте DATA_DIR.')
  process.exitCode = 1
} else {
  process.umask(0o077)
  const db = openDatabase(dataDir)
  try {
    const user = db.prepare('SELECT id, password FROM users WHERE username_key = ?').get(nameKey(username))
    if (!user) {
      console.error('Пользователь не найден.')
      process.exitCode = 1
    } else {
      const password = randomBytes(21).toString('base64url')
      replacePassword(db, String(user.id), String(user.password), await hashPassword(password))
      console.log('Все сессии и ключи отозваны. После входа смените пароль в настройках.')
      console.log(password)
    }
  } finally {
    db.close()
  }
}
