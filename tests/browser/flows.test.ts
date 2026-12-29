import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chromium, webkit, type Page } from 'playwright-core'
import { fixture } from '../support.ts'
import { videoFixture } from '../video.ts'

const setupCode = 'disposable-local-setup-code'
const password = 'a-test-only-password'
const engines = { chromium, webkit }
const engine = process.env.BROWSER === 'webkit' ? 'webkit' : 'chromium'

async function start(t: TestContext, mobile = false, open = false) {
  const browser = await engines[engine].launch()
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 865 },
    hasTouch: mobile,
    isMobile: mobile,
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(7000)
  t.after(async () => {
    if (process.env.SCREENSHOTS) await screenshot(page, 'end-' + (mobile ? 'mobile' : 'desktop'))
    await browser.close()
    assert.deepEqual(errors, [])
  })
  const { app } = await fixture(t, {
    REGISTRATION_OPEN: open ? 'true' : 'false', STATIC_FILES: 'true', SETUP_CODE: setupCode,
  })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  await page.goto(url)
  await page.locator('.tile').first().waitFor()
  return page
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function screenshot(page: Page, id: string) {
  if (!process.env.SCREENSHOTS) return
  await page.screenshot({ path: join(process.env.SCREENSHOTS, engine + '-' + id + '.png') })
}

async function drop(page: Page, path: string, name: string, padding = 0) {
  const body = await readFile(path, 'base64')
  await page.evaluate(({ body, name, padding }) => {
    const transfer = new DataTransfer()
    const type = /\.mp4$/i.test(name) ? 'video/mp4' : 'image/gif'
    transfer.items.add(new File([Uint8Array.from(atob(body), c => c.charCodeAt(0)), new Uint8Array(padding)], name, { type }))
    for (const type of ['dragenter', 'dragover', 'drop']) {
      document.body.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }))
    }
  }, { body, name, padding })
}

async function credentials(page: Page) {
  await page.getByPlaceholder('Ваш логин').fill('Рысь')
  await page.locator('input[autocomplete$="-password"]').fill(password)
}

test('desktop – drop, first login, edit, search, download, drag out, duplicate, favorite and logout', async t => {
  const page = await start(t)
  const guestSearch = page.getByRole('textbox', { name: 'Поиск GIF' })
  await guestSearch.fill('клавиатура')
  await button(page, 'Сейчас всё сделаю').waitFor()
  assert.equal(await page.locator('.tile').count(), 1)
  await guestSearch.press('Escape')
  const name = 'Южный ветер.gif'
  const path = 'public/picks/garden.gif'
  await drop(page, path, name)
  await page.getByRole('heading', { name: 'Первый запуск' }).waitFor()
  await screenshot(page, 'setup')
  await page.getByPlaceholder('Одноразовый код').fill(setupCode)
  await credentials(page)
  await button(page, 'Создать аккаунт').click()
  await button(page, 'Южный ветер').waitFor()
  await button(page, 'Описать').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название').fill('Каникулы')
  await dialog.getByLabel('Описание').fill('Солнечный летний день')
  await dialog.locator('#tags').fill('ёлка, дача')
  await dialog.locator('#tags').press('Enter')
  await dialog.getByPlaceholder('Свой вайб').fill('Спокойствие')
  await dialog.getByPlaceholder('Эмодзи').fill('🍏')
  await dialog.getByRole('button', { name: 'В избранное' }).click()
  await screenshot(page, 'edit')
  await page.keyboard.press('Escape')
  await button(page, 'Продолжить').click()
  assert.equal(await dialog.getByLabel('Описание').inputValue(), 'Солнечный летний день')
  await button(page, 'Сохранить').click()
  await button(page, 'Каникулы').waitFor()
  await page.reload()
  await button(page, 'Каникулы').waitFor()
  await page.keyboard.press('/')
  const search = page.getByRole('textbox', { name: 'Поиск GIF' })
  assert.ok(await search.evaluate(el => el === document.activeElement))
  await search.fill('ЕЛКА 🍏 спок')
  await button(page, 'Каникулы').waitFor()
  await search.fill('нет такого слова')
  await page.getByText('Ничего не нашлось').waitFor()
  await search.press('Escape')
  await button(page, 'Каникулы').waitFor()
  await page.waitForSelector('.open-tile img[src^="blob:"]')
  const drag = await page.locator('.open-tile img').evaluate(async (el: HTMLImageElement) => {
    await el.decode()
    const dt = new DataTransfer()
    el.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }))
    const data = { url: el.closest('a')?.href || dt.getData('text/uri-list'), types: Array.from(dt.types), download: dt.getData('DownloadURL'),
      file: dt.files[0]?.name, size: dt.files[0]?.size }
    el.dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true }))
    return data
  })
  assert.ok(drag.url.endsWith('/original.gif'))
  if (engine === 'webkit') {
    // A single custom type suppresses the macOS system image drag.
    assert.deepEqual(drag.types, [])
    assert.equal(await page.locator('.open-tile a[href]').count(), 0)
  } else {
    assert.ok(drag.download.includes(name))
    assert.equal(drag.file, name)
    assert.equal(drag.size, (await readFile(path)).byteLength)
  }
  await page.locator('.tile').first().hover()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Скачать GIF' }).click()])
  assert.deepEqual(await readFile(await download.path()), await readFile(path))
  await drop(page, path, 'other.gif')
  await page.getByText('Такая гифка уже есть').waitFor()
  assert.equal(await page.locator('.tile').count(), 1)
  await screenshot(page, 'duplicate')
  await button(page, 'Открыть').click()
  await dialog.getByLabel('Название').fill('Черновик')
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await button(page, 'Не сохранять').click()
  await button(page, 'Каникулы').waitFor()
  await page.locator('nav button').filter({ hasText: 'Избранное' }).click()
  await button(page, 'Каникулы').waitFor()
  await button(page, 'Настройки аккаунта').click()
  await button(page, 'Выйти из аккаунта').click()
  await button(page, 'Войти').waitFor()
  assert.equal((await page.request.get(drag.url)).status(), 401)
  await button(page, 'Войти').click()
  await credentials(page)
  assert.equal(await page.getByText('Создать аккаунт').count(), 0)
  await dialog.getByRole('button', { name: 'Войти' }).click()
  await button(page, 'Каникулы').waitFor()
  await button(page, 'Каникулы').click()
  await button(page, 'Удалить гифку').click()
  await button(page, 'Удалить').click()
  await page.getByText('Перетащите GIF или MP4 сюда').waitFor()
  await screenshot(page, 'empty')
})

test('mobile – sign up, save a pick, batch upload, change density, revoke a key', async t => {
  const page = await start(t, true, true)
  const dialog = page.getByRole('dialog')
  await button(page, 'Сейчас всё сделаю').click()
  await dialog.getByRole('button', { name: 'Добавить в коллекцию' }).click()
  await dialog.getByText('Создать аккаунт').click()
  await credentials(page)
  await button(page, 'Создать аккаунт').click()
  await button(page, 'Сейчас всё сделаю').waitFor()
  await button(page, 'Загрузить GIF или MP4').click()
  await page.locator('input[type=file]').setInputFiles([
    'public/picks/night.gif', 'public/picks/cat.gif', 'public/picks/garden.gif', 'public/mark.svg',
  ])
  await page.getByText('Добавлено 2 из 4').waitFor()
  await button(page, 'Подробнее').click()
  await page.getByText('Уже есть в коллекции').waitFor()
  await screenshot(page, 'batch')
  await button(page, 'Скрыть уведомление').click()
  await button(page, 'Компактная сетка').click()
  await button(page, 'Приостановить анимацию').click()
  await page.reload()
  await button(page, 'Включить анимацию').waitFor()
  assert.equal(await button(page, 'Компактная сетка').getAttribute('aria-pressed'), 'true')
  await button(page, 'night').waitFor()
  assert.equal(await page.locator('.tile').count(), 3)
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  await button(page, 'night').click()
  await dialog.getByPlaceholder('Свой вайб').waitFor()
  await screenshot(page, 'mobile-edit')
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  await button(page, 'Открыть меню').click()
  await screenshot(page, 'mobile-menu')
  await button(page, 'API').click()
  await page.getByPlaceholder('Название клиента').fill('Смартфон')
  await button(page, 'Создать').click()
  const secret = await page.locator('.secret').innerText()
  assert.ok(/^gm_/.test(secret))
  await button(page, 'Готово').click()
  await button(page, 'Отозвать ключ Смартфон').click()
  await button(page, 'Отозвать').click()
  await page.getByText('Смартфон').waitFor({ state: 'hidden' })
  const r = await page.request.get(new URL('/api/v1/library', page.url()).href, { headers: { authorization: 'Bearer ' + secret } })
  assert.equal(r.status(), 401)
})

test('mouse drag – native file, paused preview, private URL and optional temporary URL', async t => {
  const page = await start(t)
  await button(page, 'Войти').click()
  await page.getByPlaceholder('Одноразовый код').fill(setupCode)
  await credentials(page)
  await button(page, 'Создать аккаунт').click()
  await page.getByText('Перетащите GIF или MP4 сюда').waitFor()
  await drop(page, 'public/picks/sunset.gif', 'sun.gif')
  await page.waitForSelector('.open-tile img[src^="blob:"]')
  await page.evaluate(() => {
    const receiver = document.createElement('div')
    receiver.id = 'test-receiver'
    receiver.style.cssText = 'position:fixed;right:70px;top:250px;width:220px;height:140px;background:#333'
    document.body.append(receiver)
    receiver.addEventListener('dragover', e => e.preventDefault())
    receiver.addEventListener('drop', e => {
      e.preventDefault()
      receiver.dataset.drop = 'yes'
      receiver.dataset.href = e.dataTransfer!.getData('text/uri-list') || receiver.dataset.link || ''
    })
    document.addEventListener('dragstart', e => {
      receiver.dataset.drop = 'no'
      receiver.dataset.href = ''
      receiver.dataset.link = (e.target as HTMLElement).closest('a')?.href || ''
      receiver.dataset.nativeFiles = String(e.dataTransfer!.types.includes('Files'))
      receiver.dataset.files = Array.from(e.dataTransfer!.files).map(f => f.type).join(',')
      receiver.dataset.download = e.dataTransfer!.getData('DownloadURL')
    })
  })
  const receiver = page.locator('#test-receiver')
  const drag = async (paused = false) => {
    const image = page.locator('.open-tile img').first()
    await image.hover()
    if (engine === 'webkit') {
      await page.waitForSelector('.open-tile img[src^="blob:"]', { state: 'attached' })
      const info = await image.evaluate(async (el: HTMLImageElement) => {
        await el.decode()
        return { original: el.currentSrc.startsWith('blob:'), opacity: getComputedStyle(el).opacity }
      })
      assert.deepEqual(info, { original: true, opacity: paused ? '0' : '1' })
    }
    await image.dragTo(receiver)
    const { href, files, download, link, nativeFiles, drop } = await receiver.evaluate(el => ({ ...(el as HTMLElement).dataset }))
    assert.equal(drop, 'yes')
    if (engine === 'webkit') {
      assert.equal(nativeFiles, 'true')
      assert.equal(download, '')
      assert.equal(link, href)
      assert.equal(await page.locator('.open-tile a[href]').count(), 0)
    } else {
      assert.equal(files, 'image/gif')
      assert.ok(download?.startsWith('image/gif:sun.gif:'))
    }
    assert.equal(await page.locator('.drop-overlay').count(), 0)
    assert.ok(href)
    return href
  }
  const normal = await drag()
  assert.ok(normal.includes('/api/v1/gifs/'))
  const other = await page.context().browser()!.newContext()
  try {
    assert.equal((await other.request.get(normal)).status(), 401)
    await button(page, 'Приостановить анимацию').click()
    await page.waitForSelector('.open-tile img[src$=".webp"]')
    assert.equal(await drag(true), normal)
    await button(page, 'Настройки аккаунта').click()
    const setting = page.getByRole('checkbox', { name: /Временные ссылки/ })
    assert.equal(await setting.isChecked(), false)
    await setting.check()
    await screenshot(page, 'links')
    await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
    const [registration, link] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/transfer')), drag(true)])
    assert.equal(registration.status(), 201)
    assert.ok(link.includes('/api/v1/transfers/'))
    const response = await other.request.get(link)
    assert.equal(response.status(), 200)
    assert.deepEqual(await response.body(), await readFile('public/picks/sunset.gif'))
    await button(page, 'Настройки аккаунта').click()
    await button(page, 'Выйти из аккаунта').click()
    await button(page, 'Войти').waitFor()
    assert.equal((await other.request.get(link)).status(), 404)
  } finally { await other.close() }
})

test('sharing a paused GIF hands off the original file without a link', async t => {
  const page = await loginForUpload(t)
  // Record the browser handoff without opening the OS sheet or sending anything.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => true })
    Object.defineProperty(navigator, 'share', { value: async (payload: ShareData) => {
      const file = payload.files![0]!
      const reader = new FileReader()
      reader.onload = () => {
        document.body.dataset.handoff = JSON.stringify({
          fields: Object.keys(payload), name: file.name, type: file.type, body: String(reader.result).split(',')[1],
        })
      }
      reader.readAsDataURL(file)
    } })
  })
  await page.reload()
  await button(page, 'Приостановить анимацию').click()
  const transfers: string[] = []
  page.on('request', req => { if (req.url().endsWith('/transfer')) transfers.push(req.url()) })
  const path = 'public/picks/garden.gif'
  await drop(page, path, 'Летний сад.gif')
  await button(page, 'Летний сад').hover()
  if (engine === 'chromium') await button(page, 'Летний сад').click()
  await button(page, 'Поделиться').click()
  await page.waitForFunction(() => !!document.body.dataset.handoff)
  const received = JSON.parse((await page.locator('body').getAttribute('data-handoff'))!)
  assert.deepEqual(received.fields, ['files'])
  assert.equal(received.name, 'Летний сад.gif')
  assert.equal(received.type, 'image/gif')
  assert.deepEqual(Buffer.from(received.body, 'base64'), await readFile(path))
  assert.deepEqual(transfers, [])
})

if (engine === 'webkit') test('WebKit never drags a WebP placeholder or reimports its own native GIF', async t => {
  const page = await loginForUpload(t)
  const { promise, resolve } = Promise.withResolvers<void>()
  await page.route('**/original.gif', async route => { await promise; await route.continue() })
  const path = 'public/picks/garden.gif'
  await drop(page, path, 'Лето.gif')
  const img = page.locator('.open-tile img').first()
  await img.hover()
  try {
    assert.equal(await img.evaluate(el => el.dispatchEvent(new DragEvent('dragstart', {
      dataTransfer: new DataTransfer(), bubbles: true, cancelable: true,
    }))), false)
    await page.getByText(/GIF ещё загружается/).waitFor()
    assert.equal(await page.locator('.open-tile a[href]').count(), 0)
  } finally { resolve() }
  await page.waitForSelector('.open-tile img[src^="blob:"]')
  await page.getByText(/GIF ещё загружается/).waitFor({ state: 'hidden' })
  await img.evaluate(async (el: HTMLImageElement) => {
    await el.decode()
    el.dispatchEvent(new DragEvent('dragstart', { dataTransfer: new DataTransfer(), bubbles: true }))
  })
  const requests: string[] = []
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/gifs')) requests.push(r.url())
  })
  await drop(page, path, 'Лето.gif')
  await img.dispatchEvent('dragend')
  await drop(page, 'public/picks/sunset.gif', 'Закат.gif')
  await button(page, 'Закат').waitFor()
  assert.equal(requests.length, 1)
  assert.equal(await page.locator('.tile').count(), 2)
})

test('multiple pages – edits keep the visible range, a fresh filter starts at the first GIF', async t => {
  const page = await start(t)
  const base = new URL(page.url()).origin
  const register = await page.request.post(base + '/api/v1/auth/register', { data: { username: 'paginator', password, setupCode } })
  assert.equal(register.status(), 201)
  const tiny = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  for (let i = 0; i < 43; i++) {
    const response = await page.request.post(base + '/api/v1/gifs', {
      multipart: { file: { name: 'item-' + i + '.gif', mimeType: 'image/gif', buffer: Buffer.concat([tiny, Buffer.from([i])]) } },
    })
    assert.equal(response.status(), 201)
  }
  await page.reload()
  await button(page, 'Показать ещё').click()
  await button(page, 'item-0').waitFor()
  assert.equal(await page.locator('.tile').count(), 43)
  const tile = page.locator('.tile').last()
  await tile.hover()
  await tile.getByRole('button', { name: 'В избранное' }).click()
  await tile.getByRole('button', { name: 'Убрать из избранного' }).waitFor()
  assert.equal(await page.locator('.tile').count(), 43)
  await page.getByRole('textbox', { name: 'Поиск GIF' }).fill('item-10')
  await button(page, 'item-10').waitFor()
  assert.equal(await page.locator('.tile').count(), 1)
  await button(page, 'Очистить поиск').click()
  await button(page, 'item-42').waitFor()
  assert.equal(await page.locator('.tile').count(), 40)
})

test('online provider – only explicit search, preview, import, author and duplicate', async t => {
  const page = await start(t)
  const base = new URL(page.url()).origin
  const res = await page.request.post(base + '/api/v1/auth/register', { data: { username: 'online', password, setupCode } })
  assert.equal(res.status(), 201)
  const body = new Uint8Array(await readFile('public/picks/sunset.gif'))
  let searches = 0
  t.mock.method(globalThis, 'fetch', async (value: string | URL) => {
    const url = new URL(value)
    if (url.hostname === 'commons.wikimedia.org') {
      searches++
      return Response.json({ query: { pages: [{
        index: 1, title: 'File:Закат.gif',
        imageinfo: [{
          width: 368, height: 444, mime: 'image/gif', size: body.length, url: 'https://upload.wikimedia.org/test.gif',
          descriptionurl: 'https://commons.wikimedia.org/wiki/File:Sunset.gif',
          extmetadata: { Artist: { value: 'Тестовый автор' }, LicenseShortName: { value: 'CC0' } },
        }],
      }] } })
    }
    return new Response(body, { headers: { 'Content-Type': 'image/gif' } })
  })
  await page.reload()
  await page.getByText('Перетащите GIF или MP4 сюда').waitFor()
  await button(page, 'Поиск в сети').click()
  const search = page.getByRole('textbox', { name: 'Поиск GIF' })
  await search.fill('закат')
  assert.equal(searches, 0)
  await button(page, 'Найти').click()
  await button(page, 'Закат').click()
  assert.equal(searches, 1)
  await page.getByText(/Тестовый автор/).waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Добавить в коллекцию' }).click()
  await page.getByText('Добавлено в коллекцию').waitFor()
  await button(page, 'Найти').click()
  await page.locator('.tile').first().hover()
  await page.locator('.tile').getByRole('button', { name: 'Добавить в коллекцию' }).click()
  await page.getByText('Такая гифка уже есть.').waitFor()
  await button(page, 'Открыть').click()
  await page.getByRole('heading', { name: 'О гифке' }).waitFor()
  await page.getByText(/Тестовый автор/).waitFor()
  assert.equal(searches, 2)
})

test('session changes clear other tabs, including open details of a pasted GIF', async t => {
  const page = await start(t)
  const second = await page.context().newPage()
  second.setDefaultTimeout(7000)
  await second.goto(page.url())
  await button(second, 'Войти').waitFor()
  await button(page, 'Войти').click()
  await page.getByPlaceholder('Одноразовый код').fill(setupCode)
  await credentials(page)
  await button(page, 'Создать аккаунт').click()
  await second.getByText('Перетащите GIF или MP4 сюда').waitFor()
  const body = await readFile('public/picks/garden.gif', 'base64')
  await second.evaluate(body => {
    const clipboard = new DataTransfer()
    clipboard.items.add(new File([Uint8Array.from(atob(body), c => c.charCodeAt(0))], 'Сад.gif', { type: 'image/gif' }))
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: clipboard })
    document.body.dispatchEvent(paste)
  }, body)
  await button(second, 'Сад').click()
  await second.getByRole('heading', { name: 'О гифке' }).waitFor()
  await button(page, 'Настройки аккаунта').click()
  await button(page, 'Выйти из аккаунта').click()
  await button(second, 'Войти').waitFor()
  assert.equal(await second.getByRole('dialog').count(), 0)
  assert.equal(await button(second, 'Сад').count(), 0)
})

async function loginForUpload(t: TestContext, mobile = false) {
  const page = await start(t, mobile)
  const base = new URL(page.url()).origin
  const auth = await page.request.post(base + '/api/v1/auth/register', { data: { username: 'upload', password, setupCode } })
  assert.equal(auth.status(), 201)
  await page.reload()
  await page.getByText('Перетащите GIF или MP4 сюда').waitFor()
  return page
}

test('GIF upload shows intermediate browser-reported progress on a slow connection', async t => {
  const page = await loginForUpload(t)
  // Pace real reads from the browser so this works on WebKit as well as Chromium.
  const origin = new URL(page.url())
  const proxy = createServer(client => {
    const upstream = connect(Number(origin.port), '127.0.0.1')
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
    client.on('close', () => upstream.destroy())
    client.on('end', () => upstream.end())
    upstream.pipe(client)
    let received = 0
    client.on('data', chunk => {
      upstream.write(chunk)
      received += chunk.length
      if (received >= 128 * 1024) {
        received = 0
        client.pause()
        setTimeout(() => client.resume(), 45)
      }
    })
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => { proxy.close() })
  const address = proxy.address()
  assert.ok(address && typeof address === 'object')
  await page.goto('http://127.0.0.1:' + address.port)
  await page.getByText('Перетащите GIF или MP4 сюда').waitFor()
  // Bytes after the GIF trailer let us exceed OS socket buffers without a large test asset.
  await drop(page, 'public/picks/cat.gif', 'Гифка с клавиатурой.gif', 12 * 1024 * 1024)
  const bar = page.getByRole('progressbar', { name: 'Загрузка' })
  await bar.and(page.locator('[aria-valuenow]:not([aria-valuenow="0"]):not([aria-valuenow="100"])')).waitFor()
  const value = Number(await bar.getAttribute('aria-valuenow'))
  assert.ok(value > 0 && value < 100)
  await page.getByText('Гифка с клавиатурой.gif').waitFor()
  await screenshot(page, 'upload-progress')
  await page.getByText('Гифка добавлена').waitFor({ timeout: 16000 })
  assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '100')
  await button(page, 'Гифка с клавиатурой').waitFor()
  await screenshot(page, 'upload-complete')
})

test('MP4 drop shows real conversion progress and mixed batches finish after a duplicate or failure', async t => {
  const page = await loginForUpload(t, true)
  const dir = await mkdtemp(join(tmpdir(), 'gifomania-browser-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  videoFixture(dir, 7, '640x360')
  const path = join(dir, 'clip.mp4')
  const input = page.locator('input[type=file]')
  assert.match((await input.getAttribute('accept'))!, /video\/mp4/)
  await button(page, 'Загрузить GIF или MP4').click()
  await page.getByRole('dialog').getByText(/Видео превратится/).waitFor()
  await screenshot(page, 'mp4-dialog')
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
  await drop(page, path, 'Длинное название клипа с видео 2026.MP4')
  const progress = page.getByRole('progressbar', { name: /Конвертирую в GIF/ })
  await progress.and(page.locator('[aria-valuenow]:not([aria-valuenow="0"])')).waitFor({ timeout: 16000 })
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  await screenshot(page, 'mp4-conversion')
  await page.getByText('Гифка добавлена').waitFor({ timeout: 20000 })
  await button(page, 'Длинное название клипа с видео 2026').waitFor()
  const catalog = await (await page.request.get(new URL('/api/v1/gifs', page.url()).href)).json()
  assert.equal(catalog.total, 1)
  assert.equal(catalog.items[0].filename, 'Длинное название клипа с видео 2026.gif')
  const original = await page.request.get(new URL(catalog.items[0].fileUrl, page.url()).href)
  assert.equal(original.headers()['content-type'], 'image/gif')
  assert.equal((await original.body()).toString('ascii', 0, 6), 'GIF89a')
  await input.setInputFiles([
    { name: 'clip.mp4', mimeType: 'video/mp4', buffer: await readFile(path) },
    { name: 'повреждён.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a video') },
    { name: 'дом.gif', mimeType: 'image/gif', buffer: await readFile('public/picks/night.gif') },
  ])
  await button(page, 'Подробнее').click()
  await page.getByRole('progressbar', { name: /Конвертирую в GIF.*1 из 3/ }).waitFor()
  await screenshot(page, 'mp4-queue')
  await page.getByText('Добавлено 1 из 3').waitFor({ timeout: 20000 })
  await page.getByText('Уже есть в коллекции').waitFor()
  await page.getByText('Нужен файл в формате GIF или MP4.').waitFor()
  await button(page, 'дом').waitFor()
  assert.equal(await page.locator('.tile').count(), 2)
})
