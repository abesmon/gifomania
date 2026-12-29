import { useState } from 'react'
import { ArrowDownUp, Check, ChevronDown, CircleHelp, CodeXml, Compass, FolderPlus, Globe2, Grid3X3, Hash, Heart, Images, LayoutGrid, Pencil, Plus, Search, X } from 'lucide-react'
import type { Collection, Facet, Library, SortOrder } from '../shared/models.ts'
import { normalize } from '../shared/search.ts'
import { titles, type View } from './catalog.ts'
import { Dialog, moodEmoji, moods, SelectMenu } from './ui.tsx'
import { PlayButton } from './Media.tsx'
import { FolderIcon } from './Collections.tsx'

const sections = [
  { view: 'mine', label: titles.mine, icon: Images },
  { view: 'favorites', label: titles.favorites, icon: Heart },
  { view: 'picks', label: titles.picks, icon: Compass },
  { view: 'online', label: titles.online, icon: Globe2 },
] as const

const colors = ['#bd96ff', '#ff9675', '#77c9ff', '#f088bd', '#5fd4a4', '#ffd263', '#a29bff']

export function Brand() {
  return <span className="brand"><img width="36" height="36" src="/mark.svg" alt="" />Gifomania</span>
}

export function Sidebar({ view, stats, go, online, tags, tag, filter, openKeys, openHelp, allTags, close,
  folder, folderTarget, openFolder, newFolder }: {
  view: View; stats?: Library; go: (view: View) => void; online: boolean; tags: Facet[]; tag: string;
  filter: (name: string) => void; openKeys: () => void; openHelp: () => void; allTags: () => void; close?: () => void
  folder?: Collection; folderTarget?: string; openFolder: (item: Collection) => void; newFolder: () => void
}) {
  const count = (section: View) => section === 'mine' ? stats?.total : section === 'favorites' ? stats?.favorites : null
  return <div className="sidebar-content">
    <div className="sidebar-brand">
      <button type="button" onClick={() => go(stats ? 'mine' : 'picks')}><Brand /></button>
      {close && <button className="icon" aria-label="Закрыть меню" onClick={close}><X /></button>}
    </div>
    <div className="nav-scroll">
      <nav className="side-list" aria-label="Навигация">
        {sections.map(({ view: page, label, icon: Icon }) => page === 'online' && !online ? null :
          <button type="button" key={page} className={'side-item' + (!folder && page === view ? ' current' : '')}
            aria-current={!folder && page === view ? 'page' : undefined} onClick={() => go(page)}>
            <Icon size={20} />{label}{count(page) != null && <span className="count">{count(page)}</span>}
          </button>)}
      </nav>
      {stats && <section className="tags-nav collections-nav" aria-label="Мои подборки">
        <div className="aside-title">Подборки
          {!!stats.collections.length && <button className="icon" aria-label="Новая подборка" title="Новая подборка" onClick={newFolder}>
            <Plus size={19} />
          </button>}
        </div>
        <div className="side-list">
          {stats.collections.map(item =>
            <button type="button" key={item.id} data-folder-id={item.id} title={item.name} aria-label={item.name}
              aria-current={folder?.id === item.id ? 'page' : undefined}
              className={'side-item folder-row' + (folder?.id === item.id ? ' current' : '') + (folderTarget === item.id ? ' drop-target' : '')}
              onClick={() => openFolder(item)}>
              <FolderIcon color={item.color} /><span>{item.name}</span><span className="count">{item.count}</span>
            </button>)}
          {!stats.collections.length && <button type="button" className="side-item folder-row new-folder" onClick={newFolder}>
            <FolderPlus size={19} />Новая подборка
          </button>}
        </div>
      </section>}
      {tags.length > 0 && <section className="tags-nav">
        <div className="aside-title">Теги
          <button className="icon" aria-label="Искать среди тегов" title="Искать среди тегов" onClick={allTags}><Search size={16} /></button>
        </div>
        <div className="side-list">
          {tags.slice(0, 7).map((item, i) =>
            <button key={item.name} className={'side-item tag' + (tag === item.name ? ' current-tag' : '')}
              aria-pressed={tag === item.name} onClick={() => filter(item.name)}>
              <Hash color={colors[i % colors.length]} size={18} /><span>{item.name}</span><span className="count">{item.count}</span>
            </button>)}
          {tags.length > 7 && <button onClick={allTags} className="side-item more-tags"><ChevronDown size={16} />Все теги</button>}
        </div>
      </section>}
    </div>
    <div className="side-list side-footer">
      <button className="side-item" onClick={openKeys}><CodeXml size={18} />API</button>
      <button className="side-item" onClick={openHelp}><CircleHelp size={18} />Как пользоваться</button>
    </div>
  </div>
}

export function TagBrowser({ items, active, choose, close }: {
  items: Facet[]; active: string; choose: (name: string) => void; close: () => void
}) {
  const [q, set] = useState('')
  const tags = items.filter(t => normalize(t.name).includes(normalize(q)))
  return <Dialog title="Все теги" close={close}>
    <div className="stack">
      <h2>Все теги</h2>
      <input type="search" data-focus value={q} onChange={e => set(e.target.value)} placeholder="Поиск по тегам" aria-label="Поиск по тегам" />
      <div className="tag-browser">
        {tags.map(item => <button type="button" key={item.name} className="side-item tag" onClick={() => choose(item.name)}>
          {active === item.name ? <Check size={16} /> : <Hash size={16} />}<span>{item.name}</span><span className="count">{item.count}</span>
        </button>)}
        {!tags.length && <p className="muted">Таких тегов нет</p>}
      </div>
    </div>
  </Dialog>
}

export function Vibes({ items, active, choose }: { items: Facet[]; active: string; choose: (name: string) => void }) {
  if (!items.length) return null
  const ordered = Object.keys(moods).map(normalize)
  const rank = (item: Facet) => {
    const n = ordered.indexOf(normalize(item.name))
    return n === -1 ? 1000 : n
  }
  const sorted = [...items].sort((a,b) => rank(a) - rank(b))
  return <div className="vibes" aria-label="Вайб">
    <button type="button" className="chip" onClick={() => choose('')} aria-pressed={!active}>Все вайбы</button>
    {sorted.map(({ name }) => <button type="button" key={name} className="chip" aria-pressed={active === name}
      onClick={() => choose(active === name ? '' : name)}><span>{moodEmoji(name)}</span>{name}</button>)}
  </div>
}

const sortOptions = [
  { id: 'newest', label: 'Сначала новые' }, { id: 'oldest', label: 'Сначала старые' },
  { id: 'title', label: 'По названию' }, { id: 'largest', label: 'По размеру' },
]

export function GalleryHeading({ view, total, sort, changeSort, playing, toggle, compact, resize, tag, clearTag,
  folder, editFolder, chooseContents }: {
  view: View; total?: number; sort: SortOrder; changeSort: (s: SortOrder) => void; playing: boolean; toggle: () => void
  compact: boolean; resize: (value: boolean) => void; tag: string; clearTag: () => void
  folder?: Collection; editFolder: () => void; chooseContents: () => void
}) {
  return <div className={'gallery-head' + (folder ? ' folder-heading' : '')}>
    <div className="page-title">
      {folder && <FolderIcon color={folder.color} size={28} />}
      <h1 title={folder?.name}>{folder?.name ?? titles[view]}</h1>{total !== undefined && <span className="total">{total}</span>}
      {folder && <button className="icon edit-folder" onClick={editFolder} aria-label="Изменить подборку" title="Изменить подборку"><Pencil size={17} /></button>}
      {tag && <button className="active-tag" title="Убрать тег" onClick={clearTag}><span>#{tag}</span><X size={15} /></button>}
    </div>
    <div className="display-controls">
      {folder && <button className="button choose-contents" onClick={chooseContents} aria-label="Выбрать из коллекции">
        <Plus size={17} />Из коллекции
      </button>}
      {view !== 'online' && <>
        {(view === 'mine' || view === 'favorites') && <SelectMenu icon={<ArrowDownUp size={17} />} compact
          options={sortOptions} value={sort} choose={id => changeSort(id as SortOrder)} label="Сортировка" />}
        <PlayButton playing={playing} toggle={toggle} />
        <div className="separator" />
      </>}
      <div className="density">
        <button type="button" className="icon" aria-label="Крупная сетка" title="Крупная сетка"
          aria-pressed={!compact} onClick={() => resize(false)}><LayoutGrid size={18} /></button>
        <button type="button" className="icon" aria-label="Компактная сетка" title="Компактная сетка"
          aria-pressed={compact} onClick={() => resize(true)}><Grid3X3 size={18} /></button>
      </div>
    </div>
  </div>
}

export function Help({ close, openKeys }: { close: () => void; openKeys: () => void }) {
  return <Dialog title="Как пользоваться" close={close} className="help-dialog">
    <div className="stack">
      <h2>Как пользоваться</h2>
      <div><h3>Собирайте реакции</h3>
        <p>Перетащите файлы в галерею, вставьте из буфера или нажмите «Загрузить». Чтобы добавить мем, откройте «Мемы» и перетащите картинку туда. Повторы пропускаются.</p>
        <p>MP4 превратится в GIF без звука. Для стикеров TGS и WebM сохраняются исходник и версия в WebP.</p>
      </div>
      <div><h3>Находите быстрее</h3>
        <p>Откройте карточку, выберите категорию, добавьте описание, теги, вайб и эмодзи. Начните поиск с <kbd>/</kbd>. Для сброса нажмите <kbd>Esc</kbd>.</p>
      </div>
      <div><h3>Собирайте подборки</h3>
        <p>Создайте подборку в меню, перетащите на неё карточку или откройте подборку и нажмите «Из коллекции». Значок папки на карточке позволяет добавить файл в несколько подборок. Удаление подборки сохраняет все файлы.</p>
      </div>
      <div><h3>Перетаскивайте из галереи</h3>
        <p>Потяните за изображение и отпустите в нужном приложении. Если Telegram на Mac показывает один кадр, нажмите «Поделиться» или перетащите скачанный GIF из «Загрузок». Временные ссылки в настройках нужны только для приложений, которые принимают URL.</p>
      </div>
      <div><h3>Ищите в других источниках</h3>
        <p>Примеры доступны в разделе «Готовые реакции». Для внешнего поиска выберите «Поиск в сети» и укажите источник. Доступность зависит от настроек сервера.</p>
      </div>
      <button type="button" className="text-button self-start" onClick={openKeys}><CodeXml size={17} />Подключить клиент через API</button>
    </div>
  </Dialog>
}
