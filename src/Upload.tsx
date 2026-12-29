import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Copy, Film, LoaderCircle, Upload, X } from 'lucide-react'
import type { Gif, Session } from '../shared/models.ts'
import { api, ApiError, errorMessage, isVideo, type UploadProgress } from './api.ts'
import { bytes, Dialog } from './ui.tsx'

type Limits = Pick<Session, 'maxBytes' | 'maxVideoBytes' | 'maxVideoSeconds'>

export function DropPrompt({ limits, choose }: { limits: Limits; choose?: () => void }) {
  return <div className="drop-prompt">
    <span className="drop-icon"><Upload size={28} /></span>
    <strong>Перетащите GIF или MP4 сюда</strong>
    <p>GIF до {bytes(limits.maxBytes)} · MP4 до {bytes(limits.maxVideoBytes)} и {limits.maxVideoSeconds} сек.</p>
    <p>Видео превратится в GIF без звука</p>
    {choose && <button type="button" className="button primary" onClick={choose}>Выбрать файлы</button>}
  </div>
}

export function UploadDialog({ limits, close, choose }: { limits: Limits; close: () => void; choose: () => void }) {
  return <Dialog title="Загрузить GIF или MP4" close={close} className="upload-dialog">
    <div className="stack">
      <h2>Загрузка файлов</h2>
      <DropPrompt limits={limits} choose={choose} />
      <p className="muted">Файлы также можно перетащить в любое место галереи или вставить из буфера обмена.</p>
    </div>
  </Dialog>
}

export function useDrop(enabled: boolean, accept: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false)
  const callback = useRef(accept)
  useEffect(() => { callback.current = accept })
  useEffect(() => {
    let depth = 0
    // Safari's native image drag must have no custom data types. Track the
    // source in this window so moving a GIF across the grid never reuploads it.
    let source: HTMLImageElement | null = null
    const start = (e: DragEvent) => {
      source = !e.defaultPrevented && e.target instanceof HTMLImageElement ? e.target : null
    }
    const external = (e: DragEvent) => !source?.isConnected && e.dataTransfer?.types.includes('Files') &&
      !e.dataTransfer.types.includes('application/x-gifomania')
    const enter = (e: DragEvent) => {
      if (!external(e)) return
      e.preventDefault()
      if (++depth === 1 && enabled) setDragging(true)
    }
    const over = (e: DragEvent) => {
      if (!external(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
    }
    const reset = () => { source = null; depth = 0; setDragging(false) }
    const leave = (e: DragEvent) => { if (external(e) && --depth <= 0) reset() }
    const drop = (e: DragEvent) => {
      const upload = external(e) && enabled
      if (source?.isConnected || e.dataTransfer?.types.includes('Files')) e.preventDefault()
      reset()
      if (upload && e.dataTransfer) callback.current(Array.from(e.dataTransfer.files))
    }
    const paste = (e: ClipboardEvent) => {
      if (enabled && e.clipboardData?.files.length) {
        e.preventDefault()
        callback.current(Array.from(e.clipboardData.files))
      }
    }
    window.addEventListener('dragstart', start)
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragend', reset)
    window.addEventListener('drop', drop)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('dragstart', start)
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragend', reset)
      window.removeEventListener('drop', drop)
      window.removeEventListener('paste', paste)
    }
  }, [enabled])
  return dragging
}

type Job = { name: string; file?: File; gif?: Gif; duplicate?: boolean; error?: string }

const initial: UploadProgress = { stage: 'uploading', percent: 0 }

export function useUploads({ maxBytes, maxVideoBytes }: Limits, refresh: () => void) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [progress, setProgress] = useState<UploadProgress>(initial)
  const next = jobs.find((job): job is Job & { file: File } => !!job.file)
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh })
  useEffect(() => {
    if (!next) return
    const controller = new AbortController()
    const file = next.file
    const limit = isVideo(file) ? maxVideoBytes : maxBytes
    function finish(result: Job) {
      if (controller.signal.aborted) return
      setProgress(initial)
      setJobs(prev => prev.map(job => job === next ? result : job))
      if (result.gif && !result.duplicate) refreshRef.current()
    }
    if (file.size > limit) return finish({ name: file.name, error: 'Файл больше ' + bytes(limit) })
    const report = (value: UploadProgress) => setProgress(previous =>
      previous.stage === value.stage && previous.percent === value.percent ? previous : value)
    api.upload(file, report, controller.signal)
      .then(gif => finish({ name: file.name, gif }))
      .catch(e => finish(e instanceof ApiError && e.existing ? { name: file.name, gif: e.existing, duplicate: true } :
        { name: file.name, error: errorMessage(e) }))
    return () => controller.abort()
  }, [next, maxBytes, maxVideoBytes])

  const dismiss = () => { setProgress(initial); setJobs([]) }
  const enqueue = (files: File[]) => {
    setJobs(prev => [...(prev.some(j => j.file) ? prev : []), ...files.map(file => ({ file, name: file.name }))])
  }
  const update = (gif: Gif) => setJobs(prev => prev.map(job => job.gif?.id === gif.id ? { ...job, gif } : job))
  const forget = (id: string) => setJobs(prev => prev.filter(job => job.gif?.id !== id))
  return { jobs, next, progress, dismiss, enqueue, update, forget }
}

const stages = {
  uploading: 'Загрузка', checking: 'Проверяю файл', converting: 'Конвертирую в GIF',
  optimizing: 'Уменьшаю размер GIF', saving: 'Сохраняю GIF',
}

export function UploadStatus({ queue, open }: { queue: ReturnType<typeof useUploads>; open: (gif: Gif) => void }) {
  const { jobs, next, progress, dismiss } = queue
  const busy = !!next
  const [expanded, setExpanded] = useState(false)
  const duplicate = jobs.filter(j => j.duplicate).length
  const failed = jobs.filter(j => j.error).length
  const remaining = jobs.filter(j => j.file).length
  const count = jobs.length - remaining - failed - duplicate
  useEffect(() => {
    if (!jobs.length || busy || duplicate || failed) return
    const id = setTimeout(dismiss, 7500)
    return () => clearTimeout(id)
  }, [jobs, busy, duplicate, failed])
  const first = jobs[0]
  if (!first) return null
  const one = jobs.length === 1
  const converting = progress.stage === 'converting' || progress.stage === 'optimizing'
  const StatusIcon = busy ? converting ? Film : LoaderCircle : failed ? AlertCircle : duplicate ? Copy : CheckCircle2
  const title = busy ? stages[progress.stage] + (one ? '' : ' · ' + (jobs.length - remaining + 1) + ' из ' + jobs.length) :
    one ? first.error || (first.duplicate ? 'Такая гифка уже есть' : 'Гифка добавлена') : 'Добавлено ' + count + ' из ' + jobs.length
  const percent = busy ? progress.percent : 100
  return <div className="upload-status toast">
    <div className="status-head">
      <StatusIcon size={21} className={busy ? converting ? 'success' : 'spin' : failed ? 'danger' : 'success'} />
      <div className="status-summary" role="status">
        <strong>{title}</strong>
        {next ? <div className="active-file"><small title={next.name}>{next.name}</small><small>{bytes(next.file.size)}</small></div> :
          one ? <small>{first.duplicate ? first.name : first.gif?.filename ?? first.name}</small> : (duplicate > 0 || failed > 0) &&
          <small>{[duplicate ? 'Повторов ' + duplicate : '', failed ? 'Ошибок ' + failed : ''].filter(Boolean).join(' · ')}</small>}
      </div>
      {one ? first.gif && <button className="text-button" onClick={() => { open(first.gif!); dismiss() }}>{first.duplicate ? 'Открыть' : 'Описать'}</button> :
        <button className="text-button" onClick={() => setExpanded(!expanded)}>{expanded ? 'Скрыть' : 'Подробнее'}</button>}
      {!busy && <button className="icon" aria-label="Скрыть уведомление" onClick={dismiss}><X size={17} /></button>}
    </div>
    {(busy || count === jobs.length) && <div className="upload-progress">
      <div key={progress.stage} role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={percent ?? undefined} className={'upload-track' + (percent === null ? ' pending' : '')}>
        <span style={percent === null ? undefined : { width: percent + '%' }} />
      </div>
      {percent !== null && <span>{percent}%</span>}
    </div>}
    {!one && expanded && <div className="report">
      {jobs.map((job, i) => <div key={job.name + i}>
        <span>{job.name}<small>{job === next ? stages[progress.stage] : job.error ||
          (job.file ? 'Ожидает загрузки' : job.duplicate ? 'Уже есть в коллекции' : 'Добавлена')}</small></span>
        {job.gif && <button className="text-button" onClick={() => open(job.gif!)}>Открыть</button>}
      </div>)}
    </div>}
  </div>
}
