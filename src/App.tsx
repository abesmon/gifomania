import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, Compass, Globe2, Heart, LoaderCircle, LogIn, Menu, Search, SearchX, Upload, X } from 'lucide-react'
import type { Gif, Session } from '../shared/models.ts'
import { api, ApiError, errorMessage } from './api.ts'
import { AccountDialog, AuthDialog } from './Account.tsx'
import { defaults, titles, useCatalog, useStats, type Filter, type View } from './catalog.ts'
import { Details } from './Details.tsx'
import { DragUrl, isOwn, isRemote, keyOf, Masonry, Tile, type Card } from './Media.tsx'
import { Brand, GalleryHeading, Help, Sidebar, TagBrowser, Vibes } from './Navigation.tsx'
import { DropPrompt, UploadDialog, UploadStatus, useDrop, useUploads } from './Upload.tsx'
import { Dialog, SelectMenu, usePreference } from './ui.tsx'

type Popup = 'auth' | 'help' | 'upload' | 'account' | 'keys' | 'tags' | 'menu' | null
type Toast = { message: string; gif?: Gif; problem?: boolean }

export function App() {
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState(false)
  const channel = useRef<BroadcastChannel | null>(null)
  const requestId = useRef(0)
  const start = useCallback(() => {
    const id = ++requestId.current
    setSession(undefined)
    setError(false)
    api.session().then(result => {
      if (id === requestId.current) setSession(result)
    }).catch(() => { if (id === requestId.current) setError(true) })
  }, [])
  useEffect(() => {
    start()
    window.addEventListener('sessionexpired', start)
    // Cookies are shared by tabs. Clear stale previews and re-read the server on account changes.
    if (typeof BroadcastChannel !== 'undefined') {
      channel.current = new BroadcastChannel('gifomania-session')
      channel.current.onmessage = start
    }
    return () => {
      window.removeEventListener('sessionexpired', start)
      channel.current?.close()
    }
  }, [start])
  if (!session) return <main className="splash">
    <Brand />
    {error ? <><p>Не удалось подключиться к серверу</p><button className="button" onClick={start}>Повторить</button></> :
      <LoaderCircle className="spin" aria-label="Загрузка" />}
  </main>
  return <Workspace session={session} setSession={next => {
    setSession(next)
    channel.current?.postMessage('changed')
  }} />
}

function Workspace({ session, setSession }: { session: Session; setSession: (next: Session) => void }) {
  const user = session.user
  const [view, setView] = useState<View>(user ? 'mine' : 'picks')
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState<Filter>(defaults)
  const [provider, setProvider] = useState(session.providers[0]?.id ?? '')
  const [submitted, setSubmitted] = useState('')
  const [popup, setPopup] = useState<Popup>(null)
  const [detail, setDetail] = useState<Card>()
  const [toast, setToast] = useState<Toast>()
  const [imports, setImports] = useState<Record<string, Gif>>({})
  const [scale, setScale] = usePreference<'regular' | 'compact'>('density', 'regular')
  const [links, setLinks] = usePreference<'on' | 'off'>('drag-links-' + user?.id, 'off')
  const [motion, setMotion] = usePreference<'on' | 'off'>('motion', matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : 'on')
  const [importing, setImporting] = useState(false)
  const [authNext, setAuthNext] = useState<(() => void)>()
  const search = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const logoutVersion = useRef(0)
  const online = view === 'online'
  const personal = view === 'mine' || view === 'favorites'
  const playing = motion === 'on'
  const refresh = () => setRevision(r => r + 1)
  const stats = useStats(user?.id, revision)
  const catalog = useCatalog({ view, filter, submitted, provider, revision })
  const tags = view === 'picks' ? catalog.pickTags : online ? [] : stats.data?.tags ?? []
  const vibes = view === 'picks' ? catalog.pickVibes : stats.data?.vibes ?? []
  const changeFilter = (patch: Partial<Filter>) => setFilter(prev => ({ ...prev, ...patch }))
  const uploads = useUploads(session, refresh)
  const submitSearch = () => {
    const q = filter.search.trim()
    if (q && submitted === q) catalog.retry()
    else setSubmitted(q)
  }
  const clearSearch = () => { setSubmitted(''); changeFilter({ search: '' }); search.current?.focus() }

  function select(next: View) {
    setPopup(null)
    setDetail(undefined)
    setFilter(defaults)
    setSubmitted('')
    setView(next)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  function auth(callback?: () => void) {
    setAuthNext(() => callback)
    setPopup('auth')
    setDetail(undefined)
  }
  function protect(action: () => void) {
    if (user) action()
    else auth(action)
  }
  const go = (next: View) => next === 'picks' ? select(next) : protect(() => select(next))
  const showUpload = () => protect(() => setPopup('upload'))
  function acceptFiles(list: File[]) {
    if (!list.length) return
    protect(() => {
      select('mine')
      setToast(undefined)
      uploads.enqueue(list)
    })
  }
  const dragging = useDrop(!detail && (!popup || popup === 'upload'), acceptFiles)
  const showKeys = () => protect(() => setPopup('keys'))
  const chooseTag = (tag: string) => {
    setPopup(null)
    changeFilter({ tag: tag === filter.tag ? '' : tag })
    window.scrollTo(0, 0)
  }

  function signedIn(next: Session) {
    setSession(next)
    select('mine')
    authNext?.()
    setAuthNext(undefined)
  }
  function logout(next: Session) {
    logoutVersion.current++
    setSession(next)
    uploads.dismiss()
    setImports({})
    setToast(undefined)
    select('picks')
  }
  async function addItem(item: Card) {
    const version = logoutVersion.current
    const id = keyOf(item)
    if (imports[id]) { setDetail(imports[id]); return }
    if (importing) return
    setImporting(true)
    setToast(undefined)
    setDetail(undefined)
    try {
      const gif = isRemote(item) ? await api.import(provider, item.key) : await api.addPick(item.id)
      if (version !== logoutVersion.current) return
      setImports(prev => ({ ...prev, [id]: gif }))
      refresh()
      setToast({ message: 'Добавлено в коллекцию', gif })
    } catch (e) {
      if (version !== logoutVersion.current) return
      const gif = e instanceof ApiError ? e.existing : undefined
      if (gif) setImports(prev => ({ ...prev, [id]: gif }))
      setToast({ message: errorMessage(e), gif, problem: !gif })
    } finally { setImporting(false) }
  }
  const add = (item: Card) => protect(() => void addItem(item))
  function dragUrl(gif: Gif) {
    if (links !== 'on') return gif.fileUrl
    // dragstart must set the data synchronously. Register a fresh random URL
    // with the server while the user is dragging it to the destination.
    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
    void api.transfer(gif.id, key).catch(() => setToast({ message: 'Не удалось создать временную ссылку.', problem: true }))
    return '/api/v1/transfers/' + key + '/original.gif'
  }
  const updated = (gif: Gif) => {
    uploads.update(gif)
    setToast(prev => prev?.gif?.id === gif.id ? { ...prev, gif } : prev)
    setImports(prev => Object.fromEntries(Object.entries(prev).map(([key, value]) => [key, value.id === gif.id ? gif : value])))
    refresh()
  }
  async function heart(gif: Gif) {
    try { updated(await api.save(gif.id, { favorite: !gif.favorite })) }
    catch (e) { setToast({ problem: true, message: errorMessage(e) }) }
  }
  function remove(id: string) {
    setImports(prev => Object.fromEntries(Object.entries(prev).filter(([, gif]) => gif.id !== id)))
    setToast({ message: 'Гифка удалена' })
    uploads.forget(id)
    setDetail(undefined)
    refresh()
  }

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(undefined), toast.gif || toast.problem ? 6500 : 3200)
    return () => clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    document.title = titles[view] + ' · Gifomania'
  }, [view])
  useEffect(() => {
    if (popup || detail) return
    const shortcut = (event: KeyboardEvent) => {
      if (event.key === '/' && event.target !== search.current && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
      if (event.key === 'Escape') { setFilter(defaults); setSubmitted(''); search.current?.blur() }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [popup, detail])

  const sideProps = {
    view, stats: user ? stats.data : undefined, go, online: !!session.providers.length, tags, tag: filter.tag,
    filter: chooseTag, openKeys: showKeys, openHelp: () => setPopup('help'), allTags: () => setPopup('tags'),
  }
  const close = () => { setPopup(null); setAuthNext(undefined) }
  const empty = !catalog.loading && !catalog.error && !catalog.items.length
  const filtered = filter.tag || filter.search.trim() || filter.vibe
  const topActions = <>
    <button className="button primary upload-button" type="button" aria-label="Загрузить GIF или MP4" onClick={showUpload}>
      <Upload size={19} strokeWidth={2.2} /><span>Загрузить<span className="upload-formats"> GIF или MP4</span></span>
    </button>
    {user ? <button className="profile-button" aria-label="Настройки аккаунта" title={user.username} onClick={() => setPopup('account')}>
      <span className="avatar">{user.username[0]?.toUpperCase()}</span><ChevronDown size={16} />
    </button> : <button className="button login-button" onClick={() => auth()}><LogIn size={18} />Войти</button>}
  </>
  return <DragUrl.Provider value={dragUrl}>
    <aside className="sidebar"><Sidebar {...sideProps} /></aside>
    <main className="workspace">
      <header className="main-header">
        <div className="mobile-brand">
          <button className="icon" onClick={() => setPopup('menu')} aria-label="Открыть меню"><Menu size={23} /></button>
          <button type="button" onClick={() => go(user ? 'mine' : 'picks')}><Brand /></button>
        </div>
        <form className="searchbox" role="search" onSubmit={e => { e.preventDefault(); if (online) submitSearch() }}>
          <Search size={21} />
          <input type="text" ref={search} aria-label="Поиск GIF" value={filter.search} enterKeyHint="search" maxLength={online ? 150 : 200}
            onChange={e => { changeFilter({ search: e.target.value }); if (online) setSubmitted('') }}
            placeholder={online ? 'Что найти в сети?' : 'Поиск по названию, тегам, вайбу или эмодзи'} />
          {filter.search ? <button type="button" className="icon" onClick={clearSearch} aria-label="Очистить поиск"><X size={18} /></button> : <kbd>/</kbd>}
          {online && <button className="button search-submit" disabled={!filter.search.trim() || catalog.loading}>Найти</button>}
        </form>
        <div className="top-actions">{topActions}</div>
        <input hidden multiple type="file" accept="image/gif,.gif,video/mp4,.mp4" ref={files} onChange={e => {
          acceptFiles(Array.from(e.target.files ?? []))
          e.target.value = ''
        }} />
      </header>

      <GalleryHeading view={view} total={catalog.total} sort={filter.sort} changeSort={sort => changeFilter({ sort })}
        playing={playing} toggle={() => setMotion(playing ? 'off' : 'on')} compact={scale === 'compact'}
        resize={v => setScale(v ? 'compact' : 'regular')} tag={filter.tag} clearTag={() => changeFilter({ tag: '' })} />
      {online ? <div className="source-controls">
        <SelectMenu options={session.providers.map(p => ({ id: p.id, label: p.name }))} value={provider} label="Источник" align="left" icon={<Globe2 size={18} />}
          choose={id => { setSubmitted(''); setProvider(id); search.current?.focus() }} />
        <span>По кнопке «Найти» запрос отправится выбранному источнику.</span>
      </div> : <Vibes items={vibes} active={filter.vibe} choose={vibe => changeFilter({ vibe })} />}

      {personal && stats.error && <p role="alert" className="error-line">{stats.error}</p>}
      {catalog.items.length > 0 && <Masonry items={catalog.items} compact={scale === 'compact'}
        render={item => <Tile item={item} playing={online || playing} added={!!imports[keyOf(item)]} onOpen={() => setDetail(item)}
          onAdd={() => add(item)} onHeart={heart} onShareError={message => setToast({ message, problem: true })} />} />}
      {catalog.loading && <div className="loading" role="status"><LoaderCircle className="spin" size={24} />Загружаю…</div>}
      {catalog.error && <div className="empty">
        <AlertCircle /><h2>{catalog.error}</h2><button className="button" onClick={catalog.retry}>Попробовать снова</button>
      </div>}
      {empty && (online && !submitted ? <div className="empty">
        <Globe2 /><h2>Что будем искать?</h2><p>Введите запрос в строке поиска и нажмите Enter.</p>
      </div> : filtered ? <div className="empty">
        <SearchX /><h2>Ничего не нашлось</h2><p>{online ? 'Попробуйте другой запрос или источник.' : 'Попробуйте другие слова или сбросьте фильтры.'}</p>
        <button className="button" onClick={() => { setFilter(defaults); setSubmitted(''); search.current?.focus() }}>Сбросить поиск</button>
      </div> : view === 'favorites' ? <div className="empty">
        <Heart /><h2>Здесь будет избранное</h2><p>Нажмите на сердечко в углу гифки, чтобы добавить её сюда.</p>
        <button className="button" onClick={() => go('mine')}>К коллекции</button>
      </div> : <div className="empty-library">
        <DropPrompt limits={session} choose={() => files.current?.click()} />
        <button className="text-button" onClick={() => go('picks')}><Compass size={18} />Посмотреть подборку GIF</button>
      </div>)}
      {!catalog.loading && !catalog.error && catalog.more && <div className="more"><button className="button" onClick={catalog.more}>Показать ещё</button></div>}
    </main>
    {popup === 'menu' && <Dialog title="Навигация" close={close} className="mobile-menu"><Sidebar {...sideProps} close={close} /></Dialog>}
    {popup === 'tags' && <TagBrowser items={tags} active={filter.tag} choose={chooseTag} close={close} />}
    {popup === 'help' && <Help close={close} openKeys={showKeys} />}
    {popup === 'auth' && <AuthDialog session={session} done={signedIn} close={close} />}
    {popup === 'upload' && <UploadDialog limits={session} close={close} choose={() => files.current?.click()} />}
    {(popup === 'account' || popup === 'keys') && <AccountDialog session={session} stats={stats.data} logout={logout} keys={popup === 'keys'}
      links={links === 'on'} changeLinks={enabled => setLinks(enabled ? 'on' : 'off')} close={close} />}
    {detail && <Details key={keyOf(detail)} item={detail} active={playing || online} stats={stats.data} close={() => setDetail(undefined)}
      saved={gif => { updated(gif); setDetail(undefined); setToast({ message: 'Изменения сохранены' }) }}
      removed={() => { if (isOwn(detail)) remove(detail.id) }} added={!!imports[keyOf(detail)]} add={() => add(detail)} />}
    {dragging && <div className="drop-overlay"><DropPrompt limits={session} /></div>}
    <div className="notifications">
      {importing && <div className="toast"><LoaderCircle size={19} className="spin" />Добавляю в коллекцию…</div>}
      {toast && <div role="status" className="toast">
        {toast.problem && <AlertCircle className="danger" size={18} />}<span>{toast.message}</span>
        {toast.gif && <button className="text-button" onClick={() => { setDetail(toast.gif); setToast(undefined) }}>Открыть</button>}
        <button className="icon" onClick={() => setToast(undefined)} aria-label="Скрыть сообщение"><X size={16} /></button>
      </div>}
      <UploadStatus queue={uploads} open={setDetail} />
    </div>
  </DragUrl.Provider>
}
