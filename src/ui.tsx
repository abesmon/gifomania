import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, ChevronDown, Eye, EyeOff, X } from 'lucide-react'
import { normalize } from '../shared/search.ts'
import type { Attribution } from '../shared/models.ts'

export function bytes(value: number) {
  if (value < 1024) return value + ' Б'
  if (value < 1024 * 1024) return Math.round(value / 1024) + ' КБ'
  return (value / (1024 * 1024)).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ'
}

export function duration(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

export const moods: Record<string, string> = {
  'Смешно': '😂', 'Мило': '🥹', 'Чилл': '😎', 'Любовь': '❤️', 'Шок': '😱', 'Грусть': '🥲',
  'Восторг': '🤩', 'Жиза': '🫠', 'Радость': '🥳', 'Уют': '☕', 'Злость': '😤',
}
export const moodEmoji = (name: string) => Object.entries(moods)
  .find(([mood]) => normalize(name) === normalize(mood))?.[1]

export function usePreference<T extends string>(key: string, initial: T) {
  const read = () => {
    try { return localStorage.getItem(key) as T || initial } catch { return initial }
  }
  const [stored, set] = useState(() => ({ key, value: read() }))
  if (stored.key !== key) set({ key, value: read() })
  const change = (next: T) => {
    set({ key, value: next })
    try { localStorage.setItem(key, next) } catch { /* Private browsing */ }
  }
  return [stored.value, change] as const
}

export function Dialog({ title, children, close, className = '' }: {
  title: string; children: ReactNode; close: () => void; className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const down = useRef(false)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-focus]')?.focus({ preventScroll: true })
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className={'dialog ' + className} aria-label={title}
    onPointerDown={e => { down.current = e.target === ref.current }}
    onClick={e => { if (e.target === ref.current && down.current) close() }}
    onCancel={e => { e.preventDefault(); close() }}>
    <div className="dialog-content">
      <button type="button" className="icon close-dialog" aria-label="Закрыть" onClick={close}><X size={21} /></button>
      {children}
    </div>
  </dialog>
}

export function ErrorLine({ text }: { text: string }) {
  return text ? <p className="error-line" role="alert"><AlertCircle size={17} />{text}</p> : null
}

export function PasswordInput({ value, onChange, label = 'Пароль', fresh = false }: {
  label?: string; value: string; fresh?: boolean; onChange: (s: string) => void
}) {
  const [visible, set] = useState(false)
  return <label className="field">{label}
    <span className="input-wrap">
      <input type={visible ? 'text' : 'password'} autoComplete={fresh ? 'new-password' : 'current-password'}
        minLength={8} maxLength={256} required value={value} placeholder={fresh ? 'Не менее 8 символов' : 'Введите пароль'}
        onChange={e => onChange(e.target.value)} />
      <button type="button" className="icon" aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'} onClick={() => set(!visible)}>
        {visible ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </span>
  </label>
}

type MenuOption = { id: string; label: string; icon?: ReactNode }

export function SelectMenu({ options, value, label, icon, choose, align = 'right', compact = false }: {
  options: MenuOption[]; value: string; label: string; icon?: ReactNode
  choose: (id: string) => void; align?: 'left' | 'right'; compact?: boolean
}) {
  const current = options.find(o => o.id === value)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('focusin', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('focusin', close)
    }
  }, [open])
  return <div className="menu" ref={ref} onKeyDown={e => {
    if (open && e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
      ref.current?.querySelector('button')?.focus()
    }
  }}>
    <button type="button" aria-label={label} aria-expanded={open} className={'menu-toggle' + (compact ? ' compact' : '')}
      onClick={() => setOpen(!open)}>{icon}<span>{current?.label || label}</span><ChevronDown size={15} /></button>
    {open && <div className={'menu-list ' + align}>
      {options.map(o => <button key={o.id} type="button" onClick={() => { choose(o.id); setOpen(false) }}>
        {o.icon}<span>{o.label}</span>{value === o.id && <Check size={16} />}
      </button>)}
    </div>}
  </div>
}

export function Credit({ source }: { source: Attribution }) {
  return <div className="credit">
    {source.url ? <a target="_blank" rel="noopener noreferrer" href={source.url}>{source.name} ↗</a> : source.name}
    {source.author && <span> · {source.author}</span>}
    {source.license && <> · {source.licenseUrl ?
      <a target="_blank" rel="noopener noreferrer" href={source.licenseUrl}>{source.license} ↗</a> : source.license}</>}
  </div>
}
