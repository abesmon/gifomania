import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { Check, Download, FolderPlus, Heart, ImageOff, Pause, Play, Plus, Share2 } from 'lucide-react'
import type { Reaction, Media, Pick, SearchResult } from '../shared/models.ts'
import { extensions, formatName, originalName, type ImageMime } from '../shared/media.ts'
import { duration } from './ui.tsx'

export type Card = Reaction | Pick | SearchResult
export const isRemote = (item: Card): item is SearchResult => 'key' in item
export const isOwn = (item: Card): item is Reaction => 'favorite' in item
export const keyOf = (item: Card) => isRemote(item) ? item.key : item.id
export const DragUrl = createContext<(item: Reaction) => string>(item => item.fileUrl)

// On Apple WebKit even one setData() replaces the system image pasteboard,
// including the original, promised file and TIFF representation used by macOS apps.
const nativeDrag = navigator.vendor === 'Apple Computer, Inc.'
const shareable = new Set((Object.keys(extensions) as ImageMime[]).filter(type => typeof navigator.share === 'function' &&
  navigator.canShare?.({ files: [new File(['image'], originalName(type), { type })] })))

const inFlight = new Map<string, Promise<File>>()
// Share an original between the visible card, detail view and share sheet.
// Weak references let the browser drop bytes as soon as no view needs them.
const loadedFiles = new Map<string, WeakRef<File>>()

async function original(item: Media) {
  const cached = loadedFiles.get(item.fileUrl)?.deref()
  if (cached) return cached
  const pending = inFlight.get(item.fileUrl)
  if (pending) return pending
  const loading = fetch(item.fileUrl).then(async res => {
    if (!res.ok) throw new Error('Original unavailable')
    const blob = await res.blob()
    if (blob.type !== item.mimeType || blob.size !== item.size) throw new Error('Unexpected file')
    const file = new File([blob], item.filename, { type: item.mimeType })
    if (loadedFiles.size >= 128) loadedFiles.delete(loadedFiles.keys().next().value!)
    loadedFiles.set(item.fileUrl, new WeakRef(file))
    return file
  }).finally(() => inFlight.delete(item.fileUrl))
  inFlight.set(item.fileUrl, loading)
  return loading
}

function startDrag(event: DragEvent<HTMLImageElement>, item: Media, href: string, file?: File) {
  const transfer = event.dataTransfer
  const full = new URL(href, window.location.href)
  transfer.effectAllowed = 'copy'
  // Chromium uses DownloadURL for a desktop drop. Other targets may read a File or a URI instead.
  transfer.setData('DownloadURL', item.mimeType + ':' + item.filename.replaceAll(':', '-') + ':' + full.href)
  transfer.setData('text/uri-list', full.href)
  transfer.setData('text/plain', full.href)
  // Native HTML can point to a blob URL or a thumbnail instead of the original.
  // The inert template avoids fetching a second copy on dragstart.
  const container = document.createElement('template')
  const image = container.content.ownerDocument.createElement('img')
  image.src = full.href
  image.alt = item.filename
  transfer.setData('text/html', image.outerHTML)
  transfer.setData('application/x-gifomania', item.id)
  if (!Array.from(transfer.files).some(f => f.type === item.mimeType && f.size === item.size)) {
    try {
      for (let i = transfer.items.length - 1; i >= 0; i--) {
        if (transfer.items[i]?.kind === 'file') transfer.items.remove(i)
      }
      if (file) transfer.items.add(file)
    } catch { /* Browser only supports native image dragging. */ }
  }
}

export function MediaImage({ item, playing, detail = false }: { item: Card; playing: boolean; detail?: boolean }) {
  const dragUrl = useContext(DragUrl)
  const image = useRef<HTMLImageElement>(null)
  const [near, setNear] = useState(detail)
  const [hover, setHover] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [loaded, setLoaded] = useState<{ file: File; url: string }>()
  const [broken, setBroken] = useState(false)
  const remote = isRemote(item)
  useEffect(() => {
    if (detail || !image.current) return
    const observer = new IntersectionObserver(([entry]) => setNear(!!entry?.isIntersecting), { rootMargin: '200px' })
    observer.observe(image.current)
    return () => observer.disconnect()
  }, [detail])
  const still = !remote && item.durationMs === 0
  // Scrolling through photos should only fetch thumbnails. Preload the
  // original on pointer entry for a file drag, and always in the detail view.
  const load = !remote && (dragging || (near && (hover || waiting || (still ? detail : playing))))
  useEffect(() => {
    if (!load || isRemote(item)) return
    let active = true
    let url = ''
    original(item).then(file => {
      if (!active) return
      url = URL.createObjectURL(file)
      setLoaded({ file, url })
    }).catch(() => { if (active) setBroken(true) })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
      setLoaded(undefined)
    }
    // The file is immutable. Metadata edits leave the object URL valid.
  }, [load, item.previewUrl])

  if (broken) return <span className="broken" role="img" aria-label="Превью недоступно"><ImageOff /></span>
  const pausedSource = nativeDrag && !still && !playing && !!loaded
  const picture = <img ref={image} alt={item.title} decoding="async" loading={detail ? 'eager' : 'lazy'}
    src={loaded && (still || playing || nativeDrag) ? loaded.url : item.previewUrl}
    className={pausedSource ? 'paused-original' : undefined}
    draggable={remote ? false : nativeDrag ? undefined : true}
    onDragStart={nativeDrag ? undefined : e => !remote && startDrag(e, item,
      isOwn(item) ? dragUrl(item) : item.fileUrl, loaded?.file ?? loadedFiles.get(item.fileUrl)?.deref())}
    onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
    onLoad={e => { if (e.currentTarget.currentSrc === loaded?.url) setWaiting(false) }}
    onError={() => setBroken(true)} />
  if (remote || !nativeDrag) return picture

  // WebKit reads the enclosing link after dragstart. Supply the actual URL
  // without touching the native image data or making the tile a link on click.
  return <a onDragStart={e => {
    const img = image.current
    if (!loaded || !img?.complete || img.currentSrc !== loaded.url || !img.naturalWidth) {
      e.preventDefault()
      setWaiting(true)
      return
    }
    e.currentTarget.href = isOwn(item) ? dragUrl(item) : item.fileUrl
    e.dataTransfer.effectAllowed = 'copy'
    setDragging(true)
  }} onDragEnd={e => {
    e.currentTarget.removeAttribute('href')
    setDragging(false)
  }}>
    {picture}
    {pausedSource && <img className="still-preview" alt="" draggable={false} src={item.previewUrl} />}
    {waiting && <span className="drag-wait" role="status">Файл ещё загружается…</span>}
  </a>
}

export function DownloadLink({ item, label }: { item: Media; label?: string }) {
  const title = 'Скачать ' + formatName(item.mimeType)
  return <a href={item.fileUrl} download={item.filename} className={label ? 'button' : 'card-action'}
    aria-label={title} title={title}><Download size={18} />{label}</a>
}

export function ShareButton({ item, error, compact }: { item: Media; error: (message: string) => void; compact?: boolean }) {
  if (!shareable.has(item.mimeType)) return null
  async function share() {
    try {
      await navigator.share({ files: [await original(item)] })
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) error('Не получилось отправить файл. Попробуйте скачать его.')
    }
  }
  return <button type="button" className={compact ? 'card-action share-file' : 'button'} onClick={share}
    aria-label="Поделиться" title={'Поделиться ' + formatName(item.mimeType)}><Share2 size={18} /></button>
}

export function PlayButton({ playing, toggle }: { playing: boolean; toggle: () => void }) {
  const label = playing ? 'Приостановить анимацию' : 'Включить анимацию'
  return <button className="icon play-toggle" aria-label={label} title={label} onClick={toggle} type="button">
    {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
  </button>
}

type TileProps = {
  item: Card
  playing: boolean
  added: boolean
  onOpen: () => void
  onAdd: () => void
  onHeart: (item: Reaction) => void
  onOrganize: (item: Reaction) => void
  onShareError: (message: string) => void
}

export function Tile({ item, playing, added, onOpen, onAdd, onHeart, onOrganize, onShareError }: TileProps) {
  const own = isOwn(item)
  const remote = isRemote(item)
  const favorite = own && item.favorite
  const label = favorite ? 'Убрать из избранного' : 'В избранное'
  const saveLabel = added ? 'Открыть в коллекции' : 'Добавить в коллекцию'
  return <article className="tile" data-kind={remote ? undefined : item.kind}
    data-card-id={remote ? undefined : item.id} style={{ aspectRatio: ratio(item) }}>
    <button type="button" className="open-tile" aria-label={item.title} onClick={onOpen}>
      <MediaImage item={item} playing={playing} />
    </button>
    <div className="card-shade" />
    {!remote && item.durationMs > 0 && <span className="duration">{duration(item.durationMs)}</span>}
    <div className="tile-actions">
      {own ? <button className={'card-action' + (favorite ? ' selected' : '')} type="button"
        aria-label={label} title={label} onClick={() => onHeart(item)}>
        <Heart size={17} fill={favorite ? 'currentColor' : 'none'} />
      </button> : <button className={'card-action' + (added ? ' added' : '')} aria-label={saveLabel} title={saveLabel}
        onClick={onAdd}>{added ? <Check size={19} /> : <Plus size={20} />}</button>}
      {own && <button className="card-action organize-file" type="button" aria-label="В подборки" title="В подборки"
        onClick={() => onOrganize(item)}><FolderPlus size={18} /></button>}
      {!remote && <DownloadLink item={item} />}
      {!remote && nativeDrag && <ShareButton compact item={item} error={onShareError} />}
    </div>
    <span className="tile-title">{item.title}</span>
  </article>
}

const ratio = (item: Card) => Math.max(.62, Math.min(2.1, item.width / item.height))

export function Masonry({ items, compact, render }: {
  items: Card[]; compact: boolean; render: (item: Card) => ReactNode
}) {
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(Math.max(300, window.innerWidth - (window.innerWidth >= 960 ? 300 : 40)))
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(entry.contentRect.width) })
    observer.observe(container.current!)
    return () => observer.disconnect()
  }, [])
  const count = Math.max(compact ? 3 : 2, Math.floor((width + 30) / (compact ? 183 : 246)))
  const gap = width < 650 ? 10 : compact ? 12 : 16
  const columnWidth = (width - gap * (count - 1)) / count
  const heights = Array<number>(count).fill(0)
  // Keep DOM and keyboard order chronological while filling the shortest column.
  const cells = items.map(item => {
    const column = heights.indexOf(Math.min(...heights))
    const top = heights[column]!
    heights[column] = top + columnWidth / ratio(item) + gap
    const style: CSSProperties = { top, left: column * (columnWidth + gap), width: columnWidth }
    return <div style={style} key={keyOf(item)} className="tile-box">{render(item)}</div>
  })
  return <div className={'masonry' + (compact ? ' dense' : '')} ref={container}
    style={{ height: Math.max(...heights) - (items.length ? gap : 0) }}>{cells}</div>
}
