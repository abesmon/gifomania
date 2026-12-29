import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Copy, LoaderCircle, Upload, X } from 'lucide-react'
import type { Gif } from '../shared/models.ts'
import { api, ApiError, errorMessage } from './api.ts'
import { bytes, Dialog } from './ui.tsx'

export function DropPrompt({ max, choose }: { max: number; choose?: () => void }) {
  return <div className="drop-prompt">
    <span className="drop-icon"><Upload size={28} /></span>
    <strong>Перетащите GIF сюда</strong>
    <p>Один или несколько файлов до {bytes(max)} каждый</p>
    {choose && <button type="button" className="button primary" onClick={choose}>Выбрать файлы</button>}
  </div>
}

export function UploadDialog({ max, close, choose }: { max: number; close: () => void; choose: () => void }) {
  return <Dialog title="Загрузить GIF" close={close} className="upload-dialog">
    <div className="stack">
      <h2>Загрузить GIF</h2>
      <DropPrompt max={max} choose={choose} />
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
    const external = (e: DragEvent) => e.dataTransfer?.types.includes('Files') &&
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
    const reset = () => { depth = 0; setDragging(false) }
    const leave = (e: DragEvent) => { if (external(e) && --depth <= 0) reset() }
    const drop = (e: DragEvent) => {
      reset()
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      if (external(e) && enabled) callback.current(Array.from(e.dataTransfer.files))
    }
    const paste = (e: ClipboardEvent) => {
      if (enabled && e.clipboardData?.files.length) {
        e.preventDefault()
        callback.current(Array.from(e.clipboardData.files))
      }
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragend', reset)
    window.addEventListener('drop', drop)
    window.addEventListener('paste', paste)
    return () => {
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

export function useUploads(maxBytes: number, refresh: () => void) {
  const [jobs, setJobs] = useState<Job[]>([])
  const busy = jobs.some(job => job.file)
  const stamp = useRef(0)
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh })
  useEffect(() => {
    const next = jobs.find(j => j.file)
    if (!next?.file) return
    const key = stamp.current
    const file = next.file
    function finish(result: Job) {
      if (key !== stamp.current) return
      setJobs(prev => prev.map(job => job === next ? result : job))
      if (result.gif && !result.duplicate) refreshRef.current()
    }
    if (file.size > maxBytes) return finish({ name: file.name, error: 'Больше ' + bytes(maxBytes) })
    api.upload(file)
      .then(gif => finish({ name: file.name, gif }))
      .catch(e => finish(e instanceof ApiError && e.existing ? { name: file.name, gif: e.existing, duplicate: true } :
        { name: file.name, error: errorMessage(e) }))
    // Only change the active request when the first pending file changes.
  }, [jobs.find(j => j.file), maxBytes])

  const dismiss = () => { stamp.current++; setJobs([]) }
  const enqueue = (files: File[]) => {
    setJobs(prev => [...(prev.some(j => j.file) ? prev : []), ...files.map(file => ({ file, name: file.name }))])
  }
  const update = (gif: Gif) => setJobs(prev => prev.map(job => job.gif?.id === gif.id ? { ...job, gif } : job))
  const forget = (id: string) => setJobs(prev => prev.filter(job => job.gif?.id !== id))
  return { jobs, busy, dismiss, enqueue, update, forget }
}

export function UploadStatus({ queue, open }: { queue: ReturnType<typeof useUploads>; open: (gif: Gif) => void }) {
  const { jobs, busy, dismiss } = queue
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
  const StatusIcon = busy ? LoaderCircle : failed ? AlertCircle : duplicate ? Copy : CheckCircle2
  const title = busy ? 'Загрузка ' + (count + failed + duplicate + 1) + ' из ' + jobs.length :
    one ? first.error || (first.duplicate ? 'Такая гифка уже есть' : 'Гифка добавлена') : 'Добавлено ' + count + ' из ' + jobs.length
  return <div className="upload-status toast">
    <div className="status-head">
      <StatusIcon size={21} className={busy ? 'spin' : failed ? 'danger' : 'success'} />
      <div className="status-summary" role="status">
        <strong>{title}</strong>
        {one ? <small>{first.name}</small> : (duplicate > 0 || failed > 0) &&
          <small>{[duplicate ? 'Повторов ' + duplicate : '', failed ? 'Ошибок ' + failed : ''].filter(Boolean).join(' · ')}</small>}
      </div>
      {one ? first.gif && <button className="text-button" onClick={() => { open(first.gif!); dismiss() }}>{first.duplicate ? 'Открыть' : 'Описать'}</button> :
        <button className="text-button" onClick={() => setExpanded(!expanded)}>{expanded ? 'Скрыть' : 'Подробнее'}</button>}
      {!busy && <button className="icon" aria-label="Скрыть уведомление" onClick={dismiss}><X size={17} /></button>}
    </div>
    {!one && expanded && <div className="report">
      {jobs.map((job, i) => <div key={job.name + i}>
        <span>{job.name}<small>{job.error || (job.file ? 'Ожидает загрузки' : job.duplicate ? 'Уже есть в коллекции' : 'Добавлена')}</small></span>
        {job.gif && <button className="text-button" onClick={() => open(job.gif!)}>Открыть</button>}
      </div>)}
    </div>}
  </div>
}
