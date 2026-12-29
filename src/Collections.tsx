import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Folder, FolderPlus, LoaderCircle, Plus, Search, Trash2, X } from 'lucide-react'
import { collectionColors, type Collection, type CollectionColor, type Reaction } from '../shared/models.ts'
import { normalize } from '../shared/search.ts'
import { api, errorMessage } from './api.ts'
import { defaults, useCatalog } from './catalog.ts'
import { isOwn } from './Media.tsx'
import { Dialog, ErrorLine } from './ui.tsx'

const colors = {
  violet: ['Фиолетовый', '#be9cff'], blue: ['Голубой', '#77caff'], mint: ['Мятный', '#61dcb3'],
  yellow: ['Жёлтый', '#ffcf66'], orange: ['Оранжевый', '#ff956e'], pink: ['Розовый', '#f38dbf'],
} as const

export function FolderIcon({ color, size = 19 }: { color: CollectionColor; size?: number }) {
  return <Folder size={size} style={{ color: colors[color][1] }} fill="currentColor" fillOpacity={0.22} strokeWidth={1.9} />
}

export function CollectionEditor({ folder, initialColor, item, close, saved, removed }: {
  folder?: Collection; initialColor: CollectionColor; item?: Reaction; close: () => void
  saved: (folder: Collection) => void; removed?: () => void
}) {
  const [name, setName] = useState(folder?.name ?? '')
  const [color, setColor] = useState(folder?.color ?? initialColor)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const title = confirm ? 'Удалить подборку?' : folder ? 'Изменить подборку' : 'Новая подборка'
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (folder && confirm) {
        await api.deleteCollection(folder.id)
        removed?.()
      } else if (folder) saved(await api.updateCollection(folder.id, name, color))
      else saved(await api.createCollection(name, color, item ? [item.id] : undefined))
    } catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  const toggleConfirm = () => { setError(''); setConfirm(!confirm) }
  return <Dialog title={title} className="folder-editor" close={() => { if (!busy) confirm ? toggleConfirm() : close() }}>
    <form className="stack" onSubmit={submit}>
      <h2>{title}</h2>
      {confirm ? <p>Подборка «{folder?.name}» исчезнет. Все файлы останутся в вашей коллекции и других подборках.</p> : <>
        <label className="field">Название подборки
          <span className="folder-input"><FolderIcon color={color} size={21} />
            <input data-focus required maxLength={60} placeholder="Например, «Для созвонов»" value={name}
              onChange={e => { setName(e.target.value); setError('') }} />
          </span>
        </label>
        <div className="field"><span>Цвет папки</span>
          <div className="color-picker" role="group" aria-label="Цвет папки">
            {collectionColors.map(key => <button type="button" key={key} aria-label={colors[key][0]} title={colors[key][0]}
              aria-pressed={color === key} onClick={() => setColor(key)} style={{ color: colors[key][1] }}>
              <span>{color === key && <Check size={16} strokeWidth={3} />}</span>
            </button>)}
          </div>
        </div>
        {item && <p className="muted">Сразу добавим «{item.title}» в новую подборку.</p>}
      </>}
      <ErrorLine text={error} />
      <div className="editor-bottom">
        {confirm ? <>
          <button type="button" className="button" disabled={busy} onClick={toggleConfirm}>Отмена</button>
          <button type="submit" className="button destructive" disabled={busy}>Удалить</button>
        </> : <>
          {folder ? <button type="button" className="icon danger" aria-label="Удалить подборку" title="Удалить подборку"
            disabled={busy} onClick={toggleConfirm}><Trash2 size={19} /></button> : <span />}
          <button type="submit" className="button primary" disabled={busy || !name.trim()}>
            {folder ? <Check size={18} /> : <Plus size={18} />}{folder ? 'Сохранить' : item ? 'Создать и добавить' : 'Создать'}
          </button>
        </>}
      </div>
    </form>
  </Dialog>
}

function SearchBox({ value, change, label }: { value: string; change: (query: string) => void; label: string }) {
  return <div className="searchbox folder-search"><Search size={19} />
    <input type="text" value={value} onChange={e => change(e.target.value)} aria-label={label} placeholder={label} maxLength={200} />
    {value && <button type="button" className="icon" aria-label="Очистить" onClick={() => change('')}><X size={17} /></button>}
  </div>
}

// A single tap adds or removes one membership. Avoid replacing assignments
// another client may have made since the gallery loaded.
export function Organize({ item, folders, close, updated }: {
  item: Reaction; folders: Collection[]; close: () => void; updated: (item: Reaction) => void
}) {
  const [current, setCurrent] = useState<Reaction>()
  const [create, setCreate] = useState(!folders.length)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  useEffect(() => {
    const stop = new AbortController()
    api.get(item.id, stop.signal).then(setCurrent)
      .catch(e => { if (!stop.signal.aborted) setError(errorMessage(e)) })
    return () => stop.abort()
  }, [item.id])
  const filtered = folders.filter(f => normalize(f.name).includes(normalize(query)))
  async function toggle(id: string, selected: boolean) {
    if (!current || pending) return
    setPending(id)
    setError('')
    try {
      await api.changeItems(id, selected ? { remove: [item.id] } : { add: [item.id] })
      const collectionIds = selected ? current.collectionIds.filter(x => x !== id) : [...current.collectionIds, id]
      const next = { ...current, collectionIds }
      setCurrent(next)
      updated(next)
    } catch (e) { setError(errorMessage(e)) }
    finally { setPending('') }
  }
  if (create) return <CollectionEditor item={item} initialColor={collectionColors[folders.length % collectionColors.length]!}
    close={() => folders.length ? setCreate(false) : close()}
    saved={folder => {
      const source = current ?? item
      updated({ ...source, collectionIds: [...source.collectionIds, folder.id] })
      close()
    }} />
  return <Dialog title="В подборки" className="organize-dialog" close={() => { if (!pending) close() }}>
    <div className="stack">
      <div className="organize-title"><img src={item.previewUrl} alt="" />
        <div><h2>В подборки</h2><p className="muted">{item.title}</p></div>
      </div>
      {folders.length > 6 && <SearchBox label="Поиск по подборкам" value={query} change={setQuery} />}
      <div className="folder-options">
        {filtered.map(folder => {
          const selected = !!current?.collectionIds.includes(folder.id)
          return <button key={folder.id} className="side-item" type="button" aria-pressed={selected}
            disabled={!current || !!pending} onClick={() => toggle(folder.id, selected)}>
            <FolderIcon color={folder.color} size={21} /><span>{folder.name}</span>
            <span className="folder-check">{pending === folder.id ? <LoaderCircle size={15} className="spin" /> :
              selected && <Check size={15} strokeWidth={3} />}</span>
          </button>
        })}
        {!filtered.length && <p className="muted">Подборок с таким названием нет</p>}
      </div>
      <ErrorLine text={error} />
      <div className="editor-bottom">
        <button className="text-button" disabled={!!pending} onClick={() => setCreate(true)}><FolderPlus size={19} />Новая подборка</button>
        <button className="button primary" disabled={!!pending} onClick={close}>Готово</button>
      </div>
    </div>
  </Dialog>
}

export function CollectionContents({ folder, close, saved }: {
  folder: Collection; close: () => void; saved: (folder: Collection) => void
}) {
  const [search, setSearch] = useState('')
  const content = useRef<HTMLDivElement>(null)
  const [changes, setChanges] = useState<Record<string, boolean>>({})
  const [discard, setDiscard] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const catalog = useCatalog({ view: 'mine', filter: { ...defaults, search }, provider: '', submitted: '', revision: 0 })
  const add = Object.keys(changes).filter(id => changes[id])
  const remove = Object.keys(changes).filter(id => !changes[id])
  const count = add.length + remove.length
  const toggle = (item: Reaction, included: boolean) => {
    const next = { ...changes }
    if (item.id in next) delete next[item.id]
    else next[item.id] = !included
    setChanges(next)
    setError('')
  }
  async function save() {
    setBusy(true)
    try { saved(await api.changeItems(folder.id, { add, remove })) }
    catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  function requestClose() {
    if (busy) return
    if (count) setDiscard(true)
    else close()
  }
  return <Dialog title="Состав подборки" className="contents-dialog" close={requestClose}>
    <div className="stack">
      <div className="contents-heading">
        <h2><FolderIcon color={folder.color} size={24} /><span title={folder.name}>{folder.name}</span></h2>
        <p className="muted">Отметьте файлы из коллекции. Снимите отметку, чтобы убрать файл из подборки.</p>
      </div>
      <SearchBox value={search} label="Поиск по коллекции" change={q => { setSearch(q); content.current?.scrollTo(0, 0) }} />
      <div className="contents-scroll" ref={content}>
        <div className="contents-grid">
          {catalog.items.filter(isOwn).map(item => {
            const included = item.collectionIds.includes(folder.id)
            const checked = changes[item.id] ?? included
            return <button key={item.id} type="button" title={item.title} aria-label={item.title} aria-pressed={checked}
              disabled={busy || (count >= 500 && !(item.id in changes))} onClick={() => toggle(item, included)}>
              <img src={item.previewUrl} alt="" loading="lazy" draggable={false} />
              <span className="folder-check">{checked && <Check size={15} strokeWidth={3} />}</span>
            </button>
          })}
        </div>
        {catalog.loading && <div className="loading"><LoaderCircle size={22} className="spin" />Загрузка…</div>}
        {catalog.error && <div className="more"><button className="button" onClick={catalog.retry}>Повторить</button></div>}
        {!catalog.loading && !catalog.error && !catalog.items.length &&
          <p className="muted">{search ? 'Ничего не нашлось' : 'В коллекции пока нет файлов. Сначала загрузите их в галерею.'}</p>}
        {!catalog.loading && catalog.more && <div className="more"><button className="button" onClick={catalog.more}>Показать ещё</button></div>}
      </div>
      <ErrorLine text={error || catalog.error || ''} />
      <div className="editor-bottom">
        <span className="muted" aria-live="polite">{count >= 500 ? 'Сохраните первые 500 изменений' :
          'В подборке ' + (folder.count + add.length - remove.length)}</span>
        <button className="button primary" disabled={busy || !count} onClick={save}><Check size={17} />Сохранить</button>
      </div>
    </div>
    {discard && <Dialog title="Закрыть без сохранения?" close={() => setDiscard(false)}>
      <div className="stack">
        <h2>Закрыть без сохранения?</h2>
        <p>Состав подборки останется прежним. Выбранные изменения будут потеряны.</p>
        <div className="editor-bottom">
          <button className="button" onClick={() => setDiscard(false)}>Продолжить</button>
          <button className="button destructive" onClick={close}>Не сохранять</button>
        </div>
      </div>
    </Dialog>}
  </Dialog>
}
