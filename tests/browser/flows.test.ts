import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chromium, webkit, type Page } from 'playwright-core'
import { fixture } from '../support.ts'
import { tgsFixture } from '../sticker.ts'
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
    try {
      if (process.env.SCREENSHOTS && !page.isClosed()) await screenshot(page, 'end-' + (mobile ? 'mobile' : 'desktop'))
    } finally {
      await browser.close()
    }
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

async function drop(page: Page, path: string, name: string, padding = 0, folder?: string) {
  const body = await readFile(path, 'base64')
  await page.evaluate(({ body, name, padding, folder }) => {
    const transfer = new DataTransfer()
    const target = folder ? document.querySelector('[data-folder-id="' + folder + '"]')! : document.body
    const type = /\.mp4$/i.test(name) ? 'video/mp4' : /\.jpg$/i.test(name) ? 'image/jpeg' :
      /\.webp$/i.test(name) ? 'image/webp' : 'image/gif'
    transfer.items.add(new File([Uint8Array.from(atob(body), c => c.charCodeAt(0)), new Uint8Array(padding)], name, { type }))
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }))
    }
  }, { body, name, padding, folder })
}

async function credentials(page: Page) {
  await page.getByPlaceholder('Ваш логин').fill('Рысь')
  await page.locator('input[autocomplete$="-password"]').fill(password)
}

test('desktop – drop, first login, edit, search, download, drag out, duplicate, favorite and logout', async t => {
  const page = await start(t)
  const guestSearch = page.getByRole('textbox', { name: 'Поиск по коллекции' })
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
  const search = page.getByRole('textbox', { name: 'Поиск по коллекции' })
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
  await page.getByText('Этот файл уже в коллекции').waitFor()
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
  await button(page, 'Удалить из коллекции').click()
  await button(page, 'Удалить').click()
  await page.getByText('Перетащите файлы сюда').waitFor()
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
  await button(page, 'Загрузить файлы').click()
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
  await page.getByText('Перетащите файлы сюда').waitFor()
  await drop(page, 'public/picks/sunset.gif', 'sun.gif')
  await page.waitForSelector('.open-tile img[src^="blob:"]')
  const capture = await page.evaluateHandle(() => {
    const received = { url: '', link: '', files: '', download: '', nativeFiles: false, dropped: false }
    const receiver = document.createElement('div')
    receiver.id = 'test-receiver'
    receiver.style.cssText = 'position:fixed;right:70px;top:250px;width:220px;height:140px;background:#333'
    document.body.append(receiver)
    receiver.addEventListener('dragover', e => e.preventDefault())
    receiver.addEventListener('drop', e => {
      e.preventDefault()
      received.dropped = true
      received.url = e.dataTransfer!.getData('text/uri-list') || received.link
    })
    document.addEventListener('dragstart', e => {
      received.dropped = false
      received.url = ''
      received.link = (e.target as HTMLElement).closest('a')?.href || ''
      received.nativeFiles = e.dataTransfer!.types.includes('Files')
      received.files = Array.from(e.dataTransfer!.files).map(f => f.type).join(',')
      received.download = e.dataTransfer!.getData('DownloadURL')
    })
    return received
  })
  const receiver = page.locator('#test-receiver')
  const drag = async (paused = false, type = 'image/gif', name = 'sun.gif') => {
    const image = page.locator('.open-tile img').first()
    await image.hover()
    if (type !== 'image/gif') await page.waitForSelector('.open-tile img[src^="blob:"]')
    if (engine === 'webkit') {
      await page.waitForSelector('.open-tile img[src^="blob:"]', { state: 'attached' })
      const info = await image.evaluate(async (el: HTMLImageElement) => {
        await el.decode()
        return { original: el.currentSrc.startsWith('blob:'), opacity: getComputedStyle(el).opacity }
      })
      assert.deepEqual(info, { original: true, opacity: paused ? '0' : '1' })
    }
    await image.dragTo(receiver)
    const { url: href, files, download, link, nativeFiles, dropped } = await capture.jsonValue()
    assert.equal(dropped, true)
    assert.equal(new URL(href).origin, new URL(page.url()).origin)
    if (engine === 'webkit') {
      assert.equal(nativeFiles, true)
      assert.equal(download, '')
      assert.equal(link, href)
      assert.equal(await page.locator('.open-tile a[href]').count(), 0)
    } else {
      assert.equal(files, type)
      assert.ok(download?.startsWith(type + ':' + name + ':'))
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
    await drop(page, 'public/picks/approved.webp', 'happy.webp')
    await button(page, 'happy').waitFor()
    const [stickerTicket, sticker] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/transfer')), drag(false, 'image/webp', 'happy.webp'),
    ])
    assert.equal(stickerTicket.status(), 201)
    assert.ok(sticker.endsWith('/original.webp'))
    const webp = await other.request.get(sticker)
    assert.equal(webp.headers()['content-type'], 'image/webp')
    assert.deepEqual(await webp.body(), await readFile('public/picks/approved.webp'))
    await button(page, 'Настройки аккаунта').click()
    await button(page, 'Выйти из аккаунта').click()
    await button(page, 'Войти').waitFor()
    assert.equal((await other.request.get(link)).status(), 404)
  } finally {
    await capture.dispose()
    await other.close()
  }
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
  const img = page.locator('.open-tile img').first()
  try {
    await drop(page, path, 'Лето.gif')
    await img.hover()
    assert.equal(await img.evaluate(el => el.dispatchEvent(new DragEvent('dragstart', {
      dataTransfer: new DataTransfer(), bubbles: true, cancelable: true,
    }))), false)
    await page.getByText(/Файл ещё загружается/).waitFor()
    assert.equal(await page.locator('.open-tile a[href]').count(), 0)
  } finally { resolve() }
  await page.waitForSelector('.open-tile img[src^="blob:"]')
  await page.getByText(/Файл ещё загружается/).waitFor({ state: 'hidden' })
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
  await page.getByRole('textbox', { name: 'Поиск по коллекции' }).fill('item-10')
  await button(page, 'item-10').waitFor()
  assert.equal(await page.locator('.tile').count(), 1)
  await button(page, 'Очистить поиск').click()
  await button(page, 'item-42').waitFor()
  assert.equal(await page.locator('.tile').count(), 40)

  await button(page, 'Новая подборка').click()
  await page.getByLabel('Название подборки').fill('С двух страниц')
  await button(page, 'Создать').click()
  await button(page, 'Выбрать из коллекции').click()
  const picker = page.getByRole('dialog', { name: 'Состав подборки' })
  const choose = (name: string) => picker.getByRole('button', { name, exact: true })
  await choose('item-42').click()
  await choose('Показать ещё').click()
  await choose('item-0').click()
  await picker.getByText('В подборке 2').waitFor()
  await page.keyboard.press('Escape')
  await button(page, 'Продолжить').click()
  assert.equal(await choose('item-42').getAttribute('aria-pressed'), 'true')
  assert.equal(await choose('item-0').getAttribute('aria-pressed'), 'true')
  await choose('Сохранить').click()
  await picker.waitFor({ state: 'hidden' })
  await button(page, 'item-0').waitFor()
  assert.equal(await page.locator('.tile').count(), 2)
})

test('online provider – only explicit search, preview, import, author and duplicate', async t => {
  const page = await start(t)
  const base = new URL(page.url()).origin
  const res = await page.request.post(base + '/api/v1/auth/register', { data: { username: 'online', password, setupCode } })
  assert.equal(res.status(), 201)
  const body = new Uint8Array(await readFile('public/picks/sunset.gif'))
  const photo = new Uint8Array(await readFile('public/picks/sauna.jpg'))
  let searches = 0
  t.mock.method(globalThis, 'fetch', async (value: string | URL) => {
    const url = new URL(value)
    if (url.hostname === 'commons.wikimedia.org') {
      searches++
      if (url.searchParams.get('gsrsearch')?.includes('filetype:bitmap')) {
        return Response.json({ query: { pages: [{
          index: 1, title: 'File:Капибара.jpg',
          imageinfo: [{
            width: 1024, height: 768, mime: 'image/jpeg', size: photo.length, url: 'https://upload.wikimedia.org/test.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Capybara.jpg',
          }],
        }] } })
      }
      return Response.json({ query: { pages: [{
        index: 1, title: 'File:Закат.gif',
        imageinfo: [{
          width: 368, height: 444, mime: 'image/gif', size: body.length, url: 'https://upload.wikimedia.org/test.gif',
          descriptionurl: 'https://commons.wikimedia.org/wiki/File:Sunset.gif',
          extmetadata: { Artist: { value: 'Тестовый автор' }, LicenseShortName: { value: 'CC0' } },
        }],
      }] } })
    }
    if (url.pathname === '/test.jpg') return new Response(photo, { headers: { 'Content-Type': 'image/jpeg' } })
    return new Response(body, { headers: { 'Content-Type': 'image/gif' } })
  })
  await page.reload()
  await page.getByText('Перетащите файлы сюда').waitFor()
  await button(page, 'Поиск в сети').click()
  const search = page.getByRole('textbox', { name: 'Поиск в сети' })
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
  await page.getByText('Этот файл уже в коллекции.').waitFor()
  await button(page, 'Открыть').click()
  await page.getByRole('heading', { name: 'О файле' }).waitFor()
  await page.getByText(/Тестовый автор/).waitFor()
  assert.equal(searches, 2)
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
  await button(page, 'Искать').click()
  await button(page, 'Картинки').click()
  await search.fill('капибара')
  assert.equal(searches, 2)
  await button(page, 'Найти').click()
  await button(page, 'Капибара').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Добавить в коллекцию' }).click()
  await page.getByText('Добавлено в коллекцию').waitFor()
  await button(page, 'Открыть').click()
  assert.equal(await button(page, 'Картинка').getAttribute('aria-pressed'), 'true')
  await page.getByRole('dialog').getByRole('link', { name: 'Скачать JPG' }).waitFor()
  assert.equal(searches, 3)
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
  await second.getByText('Перетащите файлы сюда').waitFor()
  const body = await readFile('public/picks/garden.gif', 'base64')
  await second.evaluate(body => {
    const clipboard = new DataTransfer()
    clipboard.items.add(new File([Uint8Array.from(atob(body), c => c.charCodeAt(0))], 'Сад.gif', { type: 'image/gif' }))
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: clipboard })
    document.body.dispatchEvent(paste)
  }, body)
  await button(second, 'Сад').click()
  await second.getByRole('heading', { name: 'О файле' }).waitFor()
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
  await page.getByText('Перетащите файлы сюда').waitFor()
  return page
}

test('folders – create, search across selections, filter mixed contents, rename and delete without losing files', async t => {
  const page = await loginForUpload(t)
  await page.locator('input[type=file]').setInputFiles(['public/picks/coffee.jpg', 'public/picks/approved.webp', 'public/picks/cat.gif'])
  await page.getByText('Добавлено 3 из 3').waitFor()
  await button(page, 'Скрыть уведомление').click()
  await button(page, 'Новая подборка').click()
  await page.getByLabel('Название подборки').fill('Для созвонов')
  await button(page, 'Мятный').click()
  await screenshot(page, 'create-folder')
  await button(page, 'Создать').click()
  await page.getByRole('heading', { name: 'Для созвонов' }).waitFor()
  await page.getByText('Добавить в «Для созвонов»').waitFor()
  await button(page, 'Выбрать из коллекции').click()
  const picker = page.getByRole('dialog', { name: 'Состав подборки' })
  const pick = (name: string) => picker.getByRole('button', { name, exact: true })
  await pick('cat').click()
  await picker.getByRole('textbox').fill('approved')
  await pick('cat').waitFor({ state: 'hidden' })
  await pick('approved').click()
  await pick('Очистить').click()
  await pick('cat').waitFor()
  assert.equal(await pick('cat').getAttribute('aria-pressed'), 'true')
  await screenshot(page, 'choose-contents')
  await pick('Сохранить').click()
  await picker.waitFor({ state: 'hidden' })
  await page.locator('.folder-row').getByText('2', { exact: true }).waitFor()
  await button(page, 'approved').waitFor()
  assert.equal(await page.locator('.tile').count(), 2)
  await button(page, 'Стикеры').click()
  await button(page, 'cat').waitFor({ state: 'hidden' })
  await button(page, 'approved').waitFor()
  await button(page, 'Все').click()
  await button(page, 'Выбрать из коллекции').click()
  await pick('coffee').click()
  await pick('Закрыть').click()
  await button(page, 'Не сохранять').click()
  await picker.waitFor({ state: 'hidden' })
  await button(page, 'Выбрать из коллекции').click()
  await pick('coffee').waitFor()
  assert.equal(await pick('coffee').getAttribute('aria-pressed'), 'false')
  await pick('cat').click()
  await pick('coffee').click()
  await pick('Сохранить').click()
  await picker.waitFor({ state: 'hidden' })
  await button(page, 'coffee').waitFor()
  assert.equal(await button(page, 'cat').count(), 0)
  await button(page, 'Изменить подборку').click()
  await page.getByLabel('Название подборки').fill('Коллеги')
  await button(page, 'Сохранить').click()
  await page.getByRole('heading', { name: 'Коллеги' }).waitFor()
  await page.reload()
  await button(page, 'Коллеги').click()
  await button(page, 'coffee').waitFor()
  await button(page, 'Изменить подборку').click()
  await button(page, 'Удалить подборку').click()
  await page.getByText(/Все файлы останутся/).waitFor()
  await button(page, 'Отмена').click()
  await button(page, 'Удалить подборку').click()
  await button(page, 'Удалить').click()
  await page.getByRole('heading', { name: 'Моя коллекция' }).waitFor()
  await button(page, 'cat').waitFor()
  assert.equal(await page.locator('.tile').count(), 3)
  await button(page, 'Коллеги').waitFor({ state: 'hidden' })
})

test('folders – native drag onto a sidebar folder, duplicate uploads and direct drops from disk', async t => {
  const page = await loginForUpload(t)
  await button(page, 'Новая подборка').click()
  await page.getByLabel('Название подборки').fill('Чат')
  await button(page, 'Создать').click()
  const folder = button(page, 'Чат')
  const folderId = (await folder.getAttribute('data-folder-id'))!
  await page.getByRole('navigation').getByRole('button', { name: /Моя коллекция/ }).click()
  await drop(page, 'public/picks/cat.gif', 'Кот.gif')
  await button(page, 'Кот').waitFor()
  await button(page, 'Скрыть уведомление').click()
  const uploads: string[] = []
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/gifs')) uploads.push(r.url()) })
  const image = page.locator('.open-tile img[src^="blob:"]').first()
  await image.evaluate(el => (el as HTMLImageElement).decode())
  await image.dragTo(folder)
  await page.getByText('Добавлено в «Чат»').waitFor()
  await folder.getByText('1').waitFor()
  assert.equal(await page.locator('.drop-overlay').count(), 0)
  await image.dragTo(folder)
  await page.getByText('Уже есть в «Чат»').waitFor()
  assert.equal(uploads.length, 0)
  await button(page, 'Готовые реакции').click()
  const frog = button(page, 'Одобряю!')
  await frog.hover()
  const photo = frog.locator('img[src^="blob:"]')
  await photo.evaluate(el => (el as HTMLImageElement).decode())
  await photo.dragTo(folder)
  await folder.getByText('2').waitFor()
  await drop(page, 'public/picks/coffee.jpg', 'Кофе.jpg', 0, folderId)
  await page.getByRole('heading', { name: 'Чат' }).waitFor()
  await button(page, 'Кофе').waitFor()
  await folder.getByText('3').waitFor()
  await drop(page, 'public/picks/coffee.jpg', 'Повтор.jpg')
  await page.getByText('Уже есть в «Чат»').waitFor()
  await button(page, 'Новая подборка').click()
  await page.getByLabel('Название подборки').fill('Для утра')
  await button(page, 'Создать').click()
  await page.getByRole('heading', { name: 'Для утра' }).waitFor()
  await drop(page, 'public/picks/coffee.jpg', 'Другой файл.jpg')
  await page.getByText('Файл уже в коллекции. Добавлен в «Для утра»').waitFor()
  await button(page, 'Кофе').waitFor()
  assert.equal((await (await page.request.get(new URL('/api/v1/library', page.url()).href)).json()).total, 3)
})

test('folders – a second tab sees membership changes and keeps unsaved edits if the folder disappears', async t => {
  const page = await loginForUpload(t)
  const other = await page.context().newPage()
  other.setDefaultTimeout(7000)
  await other.goto(page.url())
  await button(other, 'Новая подборка').waitFor()
  await button(page, 'Новая подборка').click()
  await page.getByLabel('Название подборки').fill('На завтра')
  await button(page, 'Создать').click()
  await button(other, 'На завтра').click()
  await other.getByText('Добавить в «На завтра»').waitFor()
  await drop(page, 'public/picks/approved.webp', 'Стикер.webp')
  await button(other, 'Стикер').click()
  const description = other.locator('.details-dialog').getByLabel('Описание')
  await other.locator('.details-dialog').getByText('Подборки · 1').waitFor()
  await description.fill('Пока работаю')
  await button(page, 'Изменить подборку').click()
  await button(page, 'Удалить подборку').click()
  await button(page, 'Удалить').click()
  await other.locator('.page-title h1', { hasText: 'Моя коллекция' }).waitFor()
  await other.locator('.details-dialog').getByText('Подборки', { exact: true }).waitFor()
  await screenshot(other, 'folder-removed-with-edit')
  assert.equal(await description.inputValue(), 'Пока работаю')
  await button(other, 'Сохранить').click()
  await other.locator('.details-dialog').waitFor({ state: 'hidden' })
  await button(other, 'На завтра').waitFor({ state: 'hidden' })
  await button(other, 'Стикер').click()
  assert.equal(await description.inputValue(), 'Пока работаю')
  await other.close()
})

test('folders – mobile quick creation from a tile, multi-membership, intact edits and upload destinations', async t => {
  const page = await loginForUpload(t, true)
  await drop(page, 'public/picks/approved.webp', 'Класс.webp')
  await button(page, 'Класс').waitFor()
  await button(page, 'Скрыть уведомление').click()
  await page.locator('.tile').getByRole('button', { name: 'В подборки' }).click()
  await page.getByLabel('Название подборки').fill('Друзья')
  await button(page, 'Создать и добавить').click()
  await button(page, 'Класс').click()
  const details = page.locator('.details-dialog')
  const picker = page.locator('.organize-dialog')
  await details.getByLabel('Описание').fill('Новое описание')
  await details.getByRole('button', { name: 'В подборки' }).click()
  const friends = picker.getByRole('button', { name: 'Друзья', exact: true })
  await friends.and(page.locator('[aria-pressed=true]')).waitFor()
  await picker.getByRole('button', { name: 'Новая подборка' }).click()
  const name = page.getByLabel('Название подборки')
  await name.fill('друзья')
  await button(page, 'Создать и добавить').click()
  await page.getByText('Подборка с таким названием уже есть.').waitFor()
  const long = 'Совсем ' + 'длинное '.repeat(5) + 'имя 🎉'
  await name.fill(long)
  await button(page, 'Розовый').click()
  await button(page, 'Создать и добавить').click()
  await details.getByText('Подборки · 2').waitFor()
  assert.equal(await details.getByLabel('Описание').inputValue(), 'Новое описание')
  await details.getByRole('button', { name: 'В подборки' }).click()
  await friends.and(page.locator('[aria-pressed=true]')).waitFor()
  await screenshot(page, 'organize')
  await friends.click()
  await friends.and(page.locator('[aria-pressed=false]')).waitFor()
  await picker.getByRole('button', { name: 'Готово' }).click()
  await details.getByText('Подборки · 1').waitFor()
  await details.getByRole('button', { name: 'Сохранить' }).click()
  await details.waitFor({ state: 'hidden' })
  await page.reload()
  await button(page, 'Открыть меню').click()
  const menu = page.locator('.mobile-menu')
  await menu.getByRole('button', { name: 'Друзья' }).getByText('0').waitFor()
  await screenshot(page, 'folders-menu')
  await menu.getByRole('button', { name: long }).click()
  await button(page, 'Класс').waitFor()
  await screenshot(page, 'folder-mobile')
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 744 })
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), 'folder page at ' + width)
  }
  await button(page, 'Загрузить файлы').click()
  const select = page.getByLabel('Добавить в подборку')
  assert.equal(await select.locator('option:checked').innerText(), long)
  await select.selectOption({ label: 'Друзья' })
  await page.locator('input[type=file]').setInputFiles(['public/picks/night.gif', 'public/picks/coffee.jpg'])
  await page.getByText('Добавлено 2 из 2').waitFor()
  await page.getByRole('heading', { name: 'Друзья' }).waitFor()
  await button(page, 'night').waitFor()
  assert.equal(await page.locator('.tile').count(), 2)
  const result = await page.request.get(new URL('/api/v1/gifs?q=' + encodeURIComponent('Новое описание'), page.url()).href)
  assert.equal((await result.json()).total, 1)
})

test('mixed collection – categories, clipboard, changes, duplicate and verbatim download', async t => {
  const page = await loginForUpload(t)
  const dialog = page.getByRole('dialog')
  await button(page, 'Загрузить файлы').click()
  await button(page, 'Мем').click()
  await page.locator('input[type=file]').setInputFiles(['public/picks/coffee.jpg', 'public/picks/plan.jpg'])
  await page.getByText('Добавлено 2 из 2').waitFor()
  await button(page, 'coffee').waitFor()
  assert.equal(await button(page, 'Мемы').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.tile[data-kind="meme"]').count(), 2)
  await drop(page, 'public/picks/sauna.jpg', 'Отдыхаю.jpg')
  await button(page, 'Отдыхаю').click()
  assert.equal(await button(page, 'Мем').getAttribute('aria-pressed'), 'true')
  assert.equal(await dialog.locator('.play-toggle').count(), 0)
  const [download] = await Promise.all([
    page.waitForEvent('download'), dialog.getByRole('link', { name: 'Скачать JPG' }).click(),
  ])
  assert.equal(download.suggestedFilename(), 'Отдыхаю.jpg')
  assert.deepEqual(await readFile(await download.path()), await readFile('public/picks/sauna.jpg'))
  await button(page, 'Картинка').click()
  await dialog.locator('#tags').fill('выходные')
  await button(page, 'Сохранить').click()
  await button(page, 'Отдыхаю').waitFor({ state: 'hidden' })
  await button(page, 'Картинки').click()
  await button(page, 'Отдыхаю').waitFor()
  await page.getByRole('textbox', { name: 'Поиск по коллекции' }).fill('#выходные')
  await button(page, 'Отдыхаю').waitFor()
  await button(page, 'Очистить поиск').click()
  await button(page, 'Все').click()
  await page.evaluate(body => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(body), c => c.charCodeAt(0))], 'Ужас.png', { type: 'image/png' }))
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  }, await readFile('public/picks/deadlines.png', 'base64'))
  await button(page, 'Ужас').waitFor()
  await button(page, 'Стикеры').click()
  await button(page, 'Ужас').waitFor()
  assert.equal(await page.locator('.tile').count(), 1)
  await drop(page, 'public/picks/coffee.jpg', 'повтор.jpg')
  await page.getByText('Этот файл уже в коллекции').waitFor()
  await page.locator('.upload-status').getByRole('button', { name: 'Открыть' }).click()
  assert.equal(await dialog.getByLabel('Название').inputValue(), 'coffee')
  assert.equal(await button(page, 'Мем').getAttribute('aria-pressed'), 'true')
  await page.reload()
  await button(page, 'Ужас').waitFor()
  assert.equal(await page.locator('.tile').count(), 4)
})

test('mobile – filter the picks by type and keep the original sticker category after import', async t => {
  const page = await start(t, true, true)
  await button(page, 'Стикеры').click()
  await button(page, 'Одобряю!').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Добавить в коллекцию' }).click()
  await dialog.getByText('Создать аккаунт').click()
  await credentials(page)
  await button(page, 'Создать аккаунт').click()
  await button(page, 'Одобряю!').click()
  assert.equal(await button(page, 'Стикер').getAttribute('aria-pressed'), 'true')
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 750 })
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
    await button(page, 'Загрузить файлы').click()
    const picker = dialog.getByRole('group', { name: 'Категория' })
    assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth), 'picker at ' + width)
    await dialog.getByRole('button', { name: 'Закрыть' }).click()
  }
})

test('animated sticker – pause, download the source and download the animated WebP separately', async t => {
  const page = await loginForUpload(t)
  const buffer = tgsFixture()
  await page.locator('input[type=file]').setInputFiles({ name: 'Точка.tgs', mimeType: 'application/gzip', buffer })
  await button(page, 'Точка').click()
  const dialog = page.getByRole('dialog')
  assert.equal(await button(page, 'Стикер').getAttribute('aria-pressed'), 'true')
  await dialog.getByRole('button', { name: 'Приостановить анимацию' }).click()
  await dialog.getByRole('button', { name: 'Включить анимацию' }).waitFor()
  const [source] = await Promise.all([
    page.waitForEvent('download'), dialog.getByRole('link', { name: /Скачать исходник TGS/ }).click(),
  ])
  assert.equal(source.suggestedFilename(), 'Точка.tgs')
  assert.deepEqual(await readFile(await source.path()), buffer)
  const [copy] = await Promise.all([
    page.waitForEvent('download'), dialog.getByRole('link', { name: 'Скачать WebP' }).click(),
  ])
  assert.equal(copy.suggestedFilename(), 'Точка.webp')
  assert.ok((await readFile(await copy.path())).includes('ANIM'))
})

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
  await page.getByText('Перетащите файлы сюда').waitFor()
  // Bytes after the GIF trailer let us exceed OS socket buffers without a large test asset.
  await drop(page, 'public/picks/cat.gif', 'Гифка с клавиатурой.gif', 12 * 1024 * 1024)
  const bar = page.getByRole('progressbar', { name: 'Загрузка' })
  await bar.and(page.locator('[aria-valuenow]:not([aria-valuenow="0"]):not([aria-valuenow="100"])')).waitFor()
  const value = Number(await bar.getAttribute('aria-valuenow'))
  assert.ok(value > 0 && value < 100)
  await page.getByText('Гифка с клавиатурой.gif').waitFor()
  await screenshot(page, 'upload-progress')
  await page.getByText('Добавлено в коллекцию').waitFor({ timeout: 16000 })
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
  await button(page, 'Загрузить файлы').click()
  await page.getByRole('dialog').getByText(/MP4 .* GIF без звука/).waitFor()
  await screenshot(page, 'mp4-dialog')
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
  await drop(page, path, 'Длинное название клипа с видео 2026.MP4')
  const progress = page.getByRole('progressbar', { name: /Конвертирую в GIF/ })
  await progress.and(page.locator('[aria-valuenow]:not([aria-valuenow="0"])')).waitFor({ timeout: 16000 })
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  await screenshot(page, 'mp4-conversion')
  await page.getByText('Добавлено в коллекцию').waitFor({ timeout: 20000 })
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
  await page.getByText(/Поддерживаются GIF, JPEG/).waitFor()
  await button(page, 'дом').waitFor()
  assert.equal(await page.locator('.tile').count(), 2)
})
