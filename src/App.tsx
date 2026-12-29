import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, Compass, Globe2, Heart, LoaderCircle, LogIn, Menu, Search, SearchX, Upload, X } from 'lucide-react'
import { collectionColors, type Collection, type Reaction, type Session } from '../shared/models.ts'
import { originalName, type MediaKind } from '../shared/media.ts'
import { CategoryFilter } from './Categories.tsx'
import { CollectionContents, CollectionEditor, Organize } from './Collections.tsx'
import { api, ApiError, errorMessage } from './api.ts'
import { AccountDialog, AuthDialog } from './Account.tsx'
import { defaults, titles, useCatalog, useStats, type Filter, type View } from './catalog.ts'
import { Details } from './Details.tsx'
import { DragUrl, isOwn, isRemote, keyOf, Masonry, Tile, type Card } from './Media.tsx'
import { Brand, GalleryHeading, Help, Sidebar, TagBrowser, Vibes } from './Navigation.tsx'
import { DropPrompt, UploadDialog, UploadStatus, useDrop, useUploads } from './Upload.tsx'
import { Dialog, SelectMenu, usePreference } from './ui.tsx'

type Popup = 'auth' | 'help' | 'upload' | 'account' | 'keys' | 'tags' | 'menu' | 'newFolder' | 'editFolder' | 'contents' | null
type Toast = { message: string; reaction?: Reaction; problem?: boolean }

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
  const [selectedFolder, setSelectedFolder] = useState<Collection>()
  const [uploadFolder, setUploadFolder] = useState<Collection>()
  const [organizing, setOrganizing] = useState<Reaction>()
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState<Filter>(defaults)
  const [uploadKind, setUploadKind] = useState<MediaKind | ''>('')
  const [provider, setProvider] = useState(session.providers[0]?.id ?? '')
  const [submitted, setSubmitted] = useState('')
  const [popup, setPopup] = useState<Popup>(null)
  const [detail, setDetail] = useState<Card>()
  const [toast, setToast] = useState<Toast>()
  const [imports, setImports] = useState<Record<string, Reaction>>({})
  const [scale, setScale] = usePreference<'regular' | 'compact'>('density', 'regular')
  const [links, setLinks] = usePreference<'on' | 'off'>('drag-links-' + user?.id, 'off')
  const [motion, setMotion] = usePreference<'on' | 'off'>('motion', matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : 'on')
  const [importing, setImporting] = useState(false)
  const [authNext, setAuthNext] = useState<(() => void)>()
  const search = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const logoutVersion = useRef(0)
  const libraryChannel = useRef<BroadcastChannel | null>(null)
  const online = view === 'online'
  const personal = view === 'mine' || view === 'favorites'
  const playing = motion === 'on'
  const refresh = () => {
    setRevision(r => r + 1)
    libraryChannel.current?.postMessage('changed')
  }
  const stats = useStats(user?.id, revision, selectedFolder?.id)
  const folders = stats.data?.collections ?? []
  const folder = folders.find(f => f.id === selectedFolder?.id) ?? selectedFolder
  const catalog = useCatalog({ view, collection: folder?.id, filter, submitted, provider, revision })
  const tags = view === 'picks' ? catalog.pickTags : online ? [] : stats.tags
  const vibes = view === 'picks' ? catalog.pickVibes : stats.vibes
  const changeFilter = (patch: Partial<Filter>) => setFilter(prev => ({ ...prev, ...patch }))
  const uploads = useUploads(session, refresh)
  useEffect(() => {
    if (!user || typeof BroadcastChannel === 'undefined') return
    const events = new BroadcastChannel('gifomania-library-' + user.id)
    libraryChannel.current = events
    events.onmessage = () => setRevision(r => r + 1)
    return () => { libraryChannel.current = null; events.close() }
  }, [user?.id])
  useEffect(() => {
    if (!catalog.missingFolder) return
    // Another tab or API client removed the open collection. Preserve an
    // unsaved file description and only close dialogs tied to that folder.
    setSelectedFolder(undefined)
    setFilter(defaults)
    setPopup(prev => prev === 'editFolder' || prev === 'contents' ? null : prev)
    setToast({ message: 'Подборка удалена. Файлы остались в коллекции' })
  }, [catalog.missingFolder])
  const submitSearch = () => {
    const q = filter.search.trim()
    if (q && submitted === q) catalog.retry()
    else setSubmitted(q)
  }
  const clearSearch = () => { setSubmitted(''); changeFilter({ search: '' }); search.current?.focus() }

  function select(next: View, kind: MediaKind | '' = '', folder?: Collection) {
    setPopup(null)
    setDetail(undefined)
    setSelectedFolder(folder)
    setOrganizing(undefined)
    setUploadFolder(undefined)
    setFilter({ ...defaults, kind })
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
  const destination = popup === 'upload' ? uploadKind : personal ? filter.kind : ''
  const targetFolder = popup === 'upload' ? uploadFolder : folder
  const showUpload = () => protect(() => {
    setUploadKind(destination)
    setUploadFolder(folder)
    setPopup('upload')
  })
  function acceptFiles(list: File[], folderId?: string) {
    if (!list.length) return
    const target = folderId ? folders.find(f => f.id === folderId) : targetFolder
    const kind = folderId ? '' : destination
    protect(() => {
      select('mine', kind, target)
      setToast(undefined)
      uploads.enqueue(list, kind, target)
    })
  }
  const { dragging, folderTarget } = useDrop(!organizing && !detail && (!popup || popup === 'upload'), acceptFiles, collect)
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
      const reaction = isRemote(item) ? await api.import(provider, item.key) : await api.addPick(item.id)
      if (version !== logoutVersion.current) return
      setImports(prev => ({ ...prev, [id]: reaction }))
      refresh()
      setToast({ message: 'Добавлено в коллекцию', reaction })
    } catch (e) {
      if (version !== logoutVersion.current) return
      const reaction = e instanceof ApiError ? e.existing : undefined
      if (reaction) setImports(prev => ({ ...prev, [id]: reaction }))
      setToast({ message: errorMessage(e), reaction, problem: !reaction })
    } finally { setImporting(false) }
  }
  const add = (item: Card) => protect(() => void addItem(item))
  function dragUrl(reaction: Reaction) {
    if (links !== 'on') return reaction.fileUrl
    // dragstart must set the data synchronously. Register a fresh random URL
    // with the server while the user is dragging it to the destination.
    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
    void api.transfer(reaction.id, key).catch(() => setToast({ message: 'Не удалось создать временную ссылку.', problem: true }))
    return '/api/v1/transfers/' + key + '/' + originalName(reaction.mimeType)
  }
  const updated = (reaction: Reaction) => {
    uploads.update(reaction)
    setDetail(prev => prev && isOwn(prev) && prev.id === reaction.id ? reaction : prev)
    setToast(prev => prev?.reaction?.id === reaction.id ? { ...prev, reaction } : prev)
    setImports(prev => Object.fromEntries(Object.entries(prev).map(([key, value]) => [key, value.id === reaction.id ? reaction : value])))
    refresh()
  }
  async function collect(id: string, folderId: string) {
    const target = folders.find(f => f.id === folderId)
    const card = catalog.items.find(item => keyOf(item) === id)
    if (!user || !target || !card || isRemote(card)) return
    const version = logoutVersion.current
    try {
      let item: Reaction
      let created = false
      if (isOwn(card)) item = card
      else {
        try {
          item = await api.addPick(id, target.id)
          created = true
        } catch (e) {
          if (!(e instanceof ApiError && e.existing)) throw e
          item = e.existing
        }
      }
      if (version !== logoutVersion.current) return
      const included = item.collectionIds.includes(target.id)
      if (!created) await api.changeItems(target.id, { add: [item.id] })
      if (version !== logoutVersion.current) return
      const reaction = included ? item : { ...item, collectionIds: [...item.collectionIds, target.id] }
      if (!isOwn(card)) setImports(prev => ({ ...prev, [id]: reaction }))
      updated(reaction)
      setToast({ message: (!created && included ? 'Уже есть в «' : 'Добавлено в «') + target.name + '»' })
    } catch (e) {
      if (version !== logoutVersion.current) return
      refresh()
      setToast({ problem: true, message: errorMessage(e) })
    }
  }
  async function heart(reaction: Reaction) {
    try { updated(await api.save(reaction.id, { favorite: !reaction.favorite })) }
    catch (e) { setToast({ problem: true, message: errorMessage(e) }) }
  }
  function remove(id: string) {
    setImports(prev => Object.fromEntries(Object.entries(prev).filter(([, reaction]) => reaction.id !== id)))
    setToast({ message: 'Удалено из коллекции' })
    uploads.forget(id)
    setDetail(undefined)
    refresh()
  }

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(undefined), toast.reaction || toast.problem ? 6500 : 3200)
    return () => clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    document.title = (folder?.name ?? titles[view]) + ' · Gifomania'
  }, [view, folder?.name])
  useEffect(() => {
    if (popup || detail || organizing) return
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
  }, [popup, detail, organizing])

  const sideProps = {
    view, stats: user ? stats.data : undefined, go, online: !!session.providers.length, tags, tag: filter.tag,
    filter: chooseTag, openKeys: showKeys, openHelp: () => setPopup('help'), allTags: () => setPopup('tags'),
    folder, folderTarget, openFolder: (item: Collection) => select('mine', '', item), newFolder: () => setPopup('newFolder'),
  }
  const close = () => { setPopup(null); setAuthNext(undefined) }
  const empty = !catalog.loading && !catalog.error && !catalog.items.length
  const filtered = filter.tag || filter.search.trim() || filter.vibe || (view !== 'mine' && filter.kind)
  const topActions = <>
    <button className="button primary upload-button" type="button" aria-label="Загрузить файлы" onClick={showUpload}>
      <Upload size={19} strokeWidth={2.2} /><span>Загрузить</span>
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
          <input type="text" ref={search} aria-label={online ? 'Поиск в сети' : 'Поиск по коллекции'} value={filter.search} enterKeyHint="search" maxLength={online ? 150 : 200}
            onChange={e => { changeFilter({ search: e.target.value }); if (online) setSubmitted('') }}
            placeholder={online ? 'Что найти в сети?' : 'Поиск по названию, тегам, вайбу или эмодзи'} />
          {filter.search ? <button type="button" className="icon" onClick={clearSearch} aria-label="Очистить поиск"><X size={18} /></button> : <kbd>/</kbd>}
          {online && <button className="button search-submit" disabled={!filter.search.trim() || catalog.loading}>Найти</button>}
        </form>
        <div className="top-actions">{topActions}</div>
        <input hidden multiple type="file" ref={files}
          accept="image/gif,.gif,image/jpeg,.jpeg,.jpg,.jfif,image/png,.png,.apng,image/webp,.webp,image/avif,.avif,video/mp4,.mp4,video/webm,.webm,.tgs" onChange={e => {
          acceptFiles(Array.from(e.target.files ?? []))
          e.target.value = ''
        }} />
      </header>

      <GalleryHeading view={view} total={catalog.total} sort={filter.sort} changeSort={sort => changeFilter({ sort })}
        folder={folder} editFolder={() => setPopup('editFolder')} chooseContents={() => setPopup('contents')}
        playing={playing} toggle={() => setMotion(playing ? 'off' : 'on')} compact={scale === 'compact'}
        resize={v => setScale(v ? 'compact' : 'regular')} tag={filter.tag} clearTag={() => changeFilter({ tag: '' })} />
      {online ? <div className="source-controls">
        <SelectMenu options={session.providers.map(p => ({ id: p.id, label: p.name }))} value={provider} label="Источник" align="left" icon={<Globe2 size={18} />}
          choose={id => { setSubmitted(''); changeFilter({ kind: '' }); setProvider(id); search.current?.focus() }} />
        {provider === 'commons' && <SelectMenu label="Искать" align="left" value={filter.kind || 'gif'}
          options={[{ id: 'gif', label: 'Гифки' }, { id: 'image', label: 'Картинки' }]}
          choose={id => { setSubmitted(''); changeFilter({ kind: id === 'image' ? 'image' : 'gif' }); search.current?.focus() }} />}
        <span>По кнопке «Найти» запрос отправится выбранному источнику.</span>
      </div> : <>
        <CategoryFilter active={filter.kind} choose={kind => changeFilter({ kind })} />
        <Vibes items={vibes} active={filter.vibe} choose={vibe => changeFilter({ vibe })} />
      </>}

      {personal && stats.error && <p role="alert" className="error-line">{stats.error}</p>}
      {catalog.items.length > 0 && <Masonry items={catalog.items} compact={scale === 'compact'}
        render={item => <Tile item={item} playing={online || playing} added={!!imports[keyOf(item)]} onOpen={() => setDetail(item)}
          onAdd={() => add(item)} onHeart={heart} onOrganize={setOrganizing} onShareError={message => setToast({ message, problem: true })} />} />}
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
        <Heart /><h2>Здесь будет избранное</h2><p>Нажмите на сердечко в углу карточки, чтобы добавить её сюда.</p>
        <button className="button" onClick={() => go('mine')}>К коллекции</button>
      </div> : <div className="empty-library">
        <DropPrompt limits={session} folder={folder} kind={destination} choose={() => files.current?.click()} />
        {folder ? <button className="text-button" onClick={() => setPopup('contents')}>Выбрать из моей коллекции</button> :
          <button className="text-button" onClick={() => go('picks')}><Compass size={18} />Посмотреть готовые реакции</button>}
      </div>)}
      {!catalog.loading && !catalog.error && catalog.more && <div className="more"><button className="button" onClick={catalog.more}>Показать ещё</button></div>}
    </main>
    {popup === 'menu' && <Dialog title="Навигация" close={close} className="mobile-menu"><Sidebar {...sideProps} close={close} /></Dialog>}
    {popup === 'tags' && <TagBrowser items={tags} active={filter.tag} choose={chooseTag} close={close} />}
    {popup === 'help' && <Help close={close} openKeys={showKeys} />}
    {popup === 'auth' && <AuthDialog session={session} done={signedIn} close={close} />}
    {popup === 'upload' && <UploadDialog limits={session} close={close} choose={() => files.current?.click()}
      folders={folders} folder={uploadFolder} changeFolder={setUploadFolder}
      kind={uploadKind} changeKind={setUploadKind} />}
    {(popup === 'newFolder' || popup === 'editFolder') && <CollectionEditor close={close}
      folder={popup === 'editFolder' ? folder : undefined} initialColor={collectionColors[folders.length % collectionColors.length]!}
      saved={next => {
        if (popup === 'newFolder') select('mine', '', next)
        else { setSelectedFolder(next); close() }
        refresh()
      }}
      removed={() => { select('mine'); refresh(); setToast({ message: 'Подборка удалена. Файлы сохранены' }) }} />}
    {popup === 'contents' && folder && <CollectionContents folder={folder} close={close}
      saved={next => { select('mine', '', next); refresh(); setToast({ message: 'Подборка обновлена' }) }} />}
    {(popup === 'account' || popup === 'keys') && <AccountDialog session={session} stats={stats.data} logout={logout} keys={popup === 'keys'}
      links={links === 'on'} changeLinks={enabled => setLinks(enabled ? 'on' : 'off')} close={close} />}
    {detail && <Details key={keyOf(detail)} item={detail} active={playing || online} stats={stats.data} close={() => setDetail(undefined)}
      organize={setOrganizing}
      saved={reaction => { updated(reaction); setDetail(undefined); setToast({ message: 'Изменения сохранены' }) }}
      removed={() => { if (isOwn(detail)) remove(detail.id) }} added={!!imports[keyOf(detail)]} add={() => add(detail)} />}
    {organizing && <Organize item={organizing} folders={folders} close={() => setOrganizing(undefined)} updated={updated} />}
    {dragging && <div className={'drop-overlay' + (folders.length && !popup ? ' with-folders' : '')}>
      <DropPrompt limits={session} kind={destination} folder={folders.find(f => f.id === folderTarget) ?? targetFolder} />
    </div>}
    <div className="notifications">
      {importing && <div className="toast"><LoaderCircle size={19} className="spin" />Добавляю в коллекцию…</div>}
      {toast && <div role="status" className="toast">
        {toast.problem && <AlertCircle className="danger" size={18} />}<span>{toast.message}</span>
        {toast.reaction && <button className="text-button" onClick={() => { setDetail(toast.reaction); setToast(undefined) }}>Открыть</button>}
        <button className="icon" onClick={() => setToast(undefined)} aria-label="Скрыть сообщение"><X size={16} /></button>
      </div>}
      <UploadStatus queue={uploads} open={setDetail} />
    </div>
  </DragUrl.Provider>
}
