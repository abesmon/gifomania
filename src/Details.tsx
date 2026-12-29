import { useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react'
import { Check, ChevronDown, Download, FolderPlus, Heart, Plus, Smile, Trash2, X } from 'lucide-react'
import type { Reaction, Library, Metadata } from '../shared/models.ts'
import { formatName } from '../shared/media.ts'
import { normalize } from '../shared/search.ts'
import { api, errorMessage } from './api.ts'
import { DownloadLink, MediaImage, isOwn, isRemote, PlayButton, ShareButton, type Card } from './Media.tsx'
import { CategoryPicker } from './Categories.tsx'
import { bytes, Credit, Dialog, duration, ErrorLine, moodEmoji, moods } from './ui.tsx'

function splitTags(parts: string[]) {
  const seen = new Set<string>()
  return parts.flatMap(part => part.split(/[,\n]/)).map(t => t.trim().replace(/^#+/, '').trim())
    .filter(t => {
      const key = normalize(t)
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
}

const emojis = ['😂', '🤣', '😭', '🥹', '😍', '❤️', '🥰', '🥳', '🤩', '😎', '🔥', '🫶',
  '✨', '💀', '👀', '🫠', '💜', '🤯', '😬', '🙃', '😴', '🤝', '👏', '👍', '🤔', '😱', '😡', '😻', '☕', '🚀']

function Editor({ item, stats, saved, removed, close, ref, organize }: {
  item: Reaction; stats?: Library; saved: (item: Reaction) => void; removed: () => void
  organize: (item: Reaction) => void
  close: () => void; ref: Ref<() => void>
}) {
  const [fields, setFields] = useState<Metadata>({
    title: item.title, description: item.description, tags: item.tags, vibe: item.vibe, emoji: item.emoji,
    favorite: item.favorite, kind: item.kind,
  })
  const [tag, setTag] = useState('')
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'emoji' | 'vibe' | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null)
  useImperativeHandle(ref, () => () => {
    if (busy) return
    if (confirm) { setConfirm(null); return }
    const changed = tag.trim() || fields.kind !== item.kind || fields.title !== item.title || fields.description !== item.description ||
      fields.vibe !== item.vibe || fields.emoji !== item.emoji || fields.favorite !== item.favorite ||
      fields.tags.length !== item.tags.length || fields.tags.some((t, i) => item.tags[i] !== t)
    if (changed) setConfirm('discard')
    else close()
  })
  const update = (patch: Partial<Metadata>) => { setFields(prev => ({ ...prev, ...patch })); setError('') }
  const commit = (value = tag) => {
    if (!value.trim()) return
    update({ tags: splitTags([...fields.tags, value]) })
    setTag('')
  }
  const removeTag = (t: string) => update({ tags: fields.tags.filter(v => v !== t) })
  const suggested = tag.trim() ? stats?.tags.filter(t => normalize(t.name).includes(normalize(tag)) &&
    !fields.tags.some(v => normalize(v) === normalize(t.name))).slice(0, 5) : []
  async function save(e: FormEvent) {
    e.preventDefault()
    const tags = splitTags([...fields.tags, tag])
    if (tags.length > 24 || tags.some(t => t.length > 40)) return setError('Можно указать до 24 тегов по 40 символов.')
    setBusy(true)
    try { saved(await api.save(item.id, { ...fields, tags })) }
    catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  async function remove() {
    setBusy(true)
    try { await api.remove(item.id); removed() }
    catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  if (confirm === 'discard') return <div className="stack">
    <h2>Закрыть без сохранения?</h2>
    <p>Изменения в карточке будут потеряны.</p>
    <div className="actions">
      <button className="button" onClick={() => setConfirm(null)}>Продолжить</button>
      <button className="button destructive" onClick={close}>Не сохранять</button>
    </div>
  </div>
  if (confirm === 'delete') return <div className="stack delete-confirm">
    <h2>Удалить из коллекции?</h2>
    <p>Файл «{item.title}» и его описание будут удалены из коллекции и всех подборок. Вернуть их не получится.</p>
    <ErrorLine text={error} />
    <div className="actions">
      <button className="button destructive" disabled={busy} onClick={remove}>Удалить</button>
      <button className="button" disabled={busy} onClick={() => setConfirm(null)}>Отмена</button>
    </div>
  </div>
  const heartLabel = fields.favorite ? 'Убрать из избранного' : 'В избранное'
  const folderCount = stats?.collections.filter(folder => item.collectionIds.includes(folder.id)).length ?? item.collectionIds.length
  return <form className="editor stack" onSubmit={save}>
    <div className="editor-title">
      <h2>О файле</h2>
      <button type="button" className="text-button" onClick={() => organize(item)} aria-label="В подборки">
        <FolderPlus size={17} />Подборки{folderCount > 0 && ' · ' + folderCount}
      </button>
    </div>
    <CategoryPicker value={fields.kind} choose={kind => { if (kind) update({ kind }) }} />
    <div className="title-field">
      <label className="field">Название
        <input value={fields.title} onChange={e => update({ title: e.target.value })} required maxLength={120} />
      </label>
      <button type="button" className={'button heart' + (fields.favorite ? ' selected' : '')}
        aria-label={heartLabel} title={heartLabel} onClick={() => update({ favorite: !fields.favorite })}>
        <Heart size={19} fill={fields.favorite ? 'currentColor' : 'none'} />
      </button>
    </div>
    <label className="field">Описание
      <textarea rows={3} value={fields.description} maxLength={2000}
        placeholder="Что здесь происходит?" onChange={e => update({ description: e.target.value })} />
    </label>
    <div className="field"><label htmlFor="tags">Теги</label>
      <div className="tag-field" onClick={e => {
        if (e.currentTarget === e.target) e.currentTarget.querySelector('input')?.focus()
      }}>
        {fields.tags.map(t => <span className="tag-item" key={t}>{t}
          <button type="button" aria-label={'Убрать тег ' + t} onClick={() => removeTag(t)}><X size={13} /></button>
        </span>)}
        <input id="tags" placeholder={fields.tags.length ? 'Ещё тег' : 'Через запятую или Enter'} value={tag}
          onChange={e => { const v = e.target.value; if (v.includes(',')) commit(v); else setTag(v) }}
          onBlur={() => commit()}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); commit() }
            if (e.key === 'Backspace' && !tag && fields.tags.length) removeTag(fields.tags.at(-1)!)
          }} />
      </div>
      {!!suggested?.length && <div className="suggested">
        {suggested.map(t => <button key={t.name} type="button" onMouseDown={e => e.preventDefault()}
          onClick={() => commit(t.name)}>#{t.name}</button>)}
      </div>}
    </div>
    <div className="meta-inputs">
      <label className="field">Вайб
        <span className="input-wrap">
          <input value={fields.vibe} onChange={e => update({ vibe: e.target.value })} maxLength={40} placeholder="Свой вайб" />
          <button type="button" className="icon" aria-label="Выбрать вайб"
            onClick={() => setPicker(picker === 'vibe' ? null : 'vibe')}><ChevronDown size={17} /></button>
        </span>
      </label>
      <label className="field">Эмодзи
        <span className="input-wrap">
          <input value={fields.emoji} onChange={e => update({ emoji: e.target.value })} maxLength={64} placeholder="Эмодзи" />
          <button type="button" className="icon" aria-label="Выбрать эмодзи"
            onClick={() => setPicker(picker === 'emoji' ? null : 'emoji')}><Smile size={18} /></button>
        </span>
      </label>
    </div>
    {picker === 'vibe' && <div className="picker">
      {[...new Set([...Object.keys(moods), ...(stats?.vibes.map(v => v.name) ?? [])])].slice(0, 28).map(v =>
        <button key={v} type="button" onClick={() => { update({ vibe: v }); setPicker(null) }}>{moodEmoji(v)} {v}</button>)}
    </div>}
    {picker === 'emoji' && <div className="picker emoji">
      {emojis.map(e => <button key={e} type="button" onClick={() => {
        if ((fields.emoji + e).length <= 64) update({ emoji: fields.emoji + e })
        setPicker(null)
      }}>{e}</button>)}
    </div>}
    {item.source && <Credit source={item.source} />}
    <ErrorLine text={error} />
    <div className="editor-bottom">
      <button type="button" className="icon danger" aria-label="Удалить из коллекции" title="Удалить из коллекции"
        disabled={busy} onClick={() => setConfirm('delete')}><Trash2 size={19} /></button>
      <button type="submit" className="button primary" disabled={busy || !fields.title.trim()}>
        <Check size={18} />{busy ? 'Сохраняю…' : 'Сохранить'}
      </button>
    </div>
  </form>
}

export function Details({ item, stats, active, close, saved, removed, add, added, organize }: {
  organize: (item: Reaction) => void
  item: Card; stats?: Library; active: boolean; close: () => void; saved: (item: Reaction) => void
  removed: () => void; add: () => void; added: boolean
}) {
  const [playing, setPlaying] = useState(active)
  const [error, setError] = useState('')
  const closeEditor = useRef<() => void>(null)
  return <Dialog title={item.title} close={() => (closeEditor.current ?? close)()} className="details-dialog">
    <div className="detail-media">
      <div className="detail-image"><MediaImage item={item} playing={playing} detail /></div>
      {!isRemote(item) && <div className="media-footer">
        <div className="media-stats">{formatName(item.mimeType)} · {item.width} × {item.height} · {bytes(item.size)}{item.durationMs > 0 && ' · ' + duration(item.durationMs)}</div>
        <div className="actions">
          {item.durationMs > 0 && <PlayButton playing={playing} toggle={() => setPlaying(!playing)} />}
          <ShareButton item={item} error={setError} />
          <DownloadLink item={item} label={isOwn(item) && item.stickerFile ? 'WebP' : 'Скачать'} />
        </div>
      </div>}
      {isOwn(item) && item.stickerFile && <a href={item.stickerFile.url} download={item.stickerFile.filename} className="text-button sticker-source">
        <Download size={16} /> Скачать исходник {item.stickerFile.filename.split('.').pop()?.toUpperCase()} · {bytes(item.stickerFile.size)}
      </a>}
      <ErrorLine text={error} />
    </div>
    <div className="detail-info">
      {isOwn(item) ? <Editor item={item} stats={stats} saved={saved} removed={removed} ref={closeEditor} close={close} organize={organize} /> : <div className="stack pick-info">
        <h2>{item.title}</h2>
        {isRemote(item) ? <Credit source={item.source} /> : <>
          <p className="muted">{item.description}</p>
          <div className="tag-list">
            <span className="tag-item mood">{item.emoji} {item.vibe}</span>
            {item.tags.map(tag => <span key={tag} className="tag-item">#{tag}</span>)}
          </div>
        </>}
        <button type="button" className="button primary full" onClick={add}>
          {added ? <Check /> : <Plus />}{added ? 'Открыть в коллекции' : 'Добавить в коллекцию'}
        </button>
      </div>}
    </div>
  </Dialog>
}
