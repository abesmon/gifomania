import { useEffect, useState, type FormEvent } from 'react'
import { ArrowUpRight, Check, ChevronRight, CircleUserRound, Copy, KeyRound, LogOut, Trash2 } from 'lucide-react'
import { api, errorMessage } from './api.ts'
import { bytes, Dialog, ErrorLine, PasswordInput } from './ui.tsx'
import type { ApiToken, Library, Session } from '../shared/models.ts'

export function AuthDialog({ session, done, close }: {
  session: Session; done: (session: Session) => void; close: () => void
}) {
  const [signup, setSignup] = useState(session.setupRequired)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [setupCode, setSetupCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const setup = signup && session.setupRequired
  const title = setup ? 'Первый запуск' : signup ? 'Создать аккаунт' : 'Вход в Gifomania'
  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      done(await api.auth(signup ? 'register' : 'login', {
        username, password, ...(setup && { setupCode }),
      }))
    } catch (e) { setError(errorMessage(e)); setBusy(false) }
  }
  return <Dialog title={title} close={() => !busy && close()} className="auth-dialog">
    <form onSubmit={submit} className="stack">
      <img className="auth-mark" src="/mark.svg" alt="" />
      <div>
        <h2>{title}</h2>
        <p className="muted">{setup ? 'Создайте аккаунт владельца. После этого регистрация будет закрыта.' :
          signup ? 'Собирайте любимые реакции в одном месте.' : 'Войдите, чтобы открыть свою коллекцию.'}</p>
      </div>
      {setup && <label className="field">Код первого запуска
        <input type="password" autoComplete="off" data-focus placeholder="Одноразовый код" value={setupCode} required
          onChange={e => setSetupCode(e.target.value)} />
        <small>{session.setupFromEnv ? <>Используйте код из переменной <code>SETUP_CODE</code> на сервере.</> :
          <>Код хранится в файле <code>setup-code</code> в папке данных. В Docker Compose его можно посмотреть командой
          <code className="snippet">docker compose exec gifomania cat /data/setup-code</code></>}</small>
      </label>}
      <label className="field">Логин
        <input data-focus={setup ? undefined : true} autoComplete="username" required minLength={2} maxLength={40}
          value={username} onChange={e => setUsername(e.target.value)} placeholder="Ваш логин" autoCapitalize="none" />
      </label>
      <PasswordInput value={password} onChange={setPassword} fresh={signup} />
      <ErrorLine text={error} />
      <button className="button primary full" disabled={busy}>{busy ? 'Секунду…' : signup ? 'Создать аккаунт' : 'Войти'}</button>
      {(session.registrationOpen || session.setupRequired) && <button type="button" className="text-button"
        onClick={() => { setSignup(!signup); setError('') }}>{signup ? 'Уже есть аккаунт? Войти' :
          session.setupRequired ? 'Создать первый аккаунт' : 'Создать аккаунт'}</button>}
    </form>
  </Dialog>
}

function ApiKeys() {
  const [tokens, setTokens] = useState<ApiToken[]>([])
  const [name, setName] = useState('')
  const [fresh, setFresh] = useState('')
  const [copied, setCopied] = useState(false)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    api.tokens().then(setTokens).catch(e => setError(errorMessage(e))).finally(() => setBusy(false))
  }, [])
  async function create(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    setError('')
    try {
      const { token, ...info } = await api.createToken(name.trim())
      setFresh(token)
      setTokens([info, ...tokens])
      setName('')
      setCopied(false)
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  async function revoke(id: string) {
    setBusy(true)
    setError('')
    try {
      await api.revokeToken(id)
      if (tokens[0]?.id === id) setFresh('')
      setTokens(tokens.filter(t => t.id !== id))
      setConfirm('')
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(fresh); setCopied(true) }
    catch { setError('Скопируйте ключ вручную из поля выше.') }
  }
  return <div className="stack">
    <p className="muted">Ключ даёт клиенту доступ к вашей коллекции, включая изменение и удаление файлов. Передавайте его в заголовке <code>Authorization: Bearer …</code>.</p>
    <a className="text-button self-start" target="_blank" rel="noreferrer" href="/openapi.json">Схема API v1 <ArrowUpRight size={16} /></a>
    {fresh ? <div className="notice stack">
      <strong>Скопируйте ключ сейчас</strong>
      <p>После закрытия он больше не появится.</p>
      <code className="secret">{fresh}</code>
      <div className="actions">
        <button className="button primary" onClick={copy}>{copied ? <Check /> : <Copy />}{copied ? 'Скопировано' : 'Скопировать'}</button>
        <button className="button" onClick={() => setFresh('')}>Готово</button>
      </div>
    </div> : <form className="inline-form" onSubmit={create}>
      <input value={name} maxLength={60} placeholder="Название клиента" aria-label="Название клиента" required onChange={e => setName(e.target.value)} />
      <button className="button primary" disabled={busy || !name.trim()}>Создать</button>
    </form>}
    <ErrorLine text={error} />
    {tokens.map(t => <div key={t.id} className="token-row">
      <div><strong>{t.name}</strong><small>{t.lastUsedAt ? 'Использован ' + new Date(t.lastUsedAt).toLocaleDateString('ru') : 'Ещё не использован'}</small></div>
      {confirm === t.id ? <div className="actions">
        <button className="text-button danger" disabled={busy} onClick={() => revoke(t.id)}>Отозвать</button>
        <button className="text-button" onClick={() => setConfirm('')}>Отмена</button>
      </div> : <button className="icon" aria-label={'Отозвать ключ ' + t.name} onClick={() => setConfirm(t.id)}><Trash2 size={18} /></button>}
    </div>)}
  </div>
}

type AccountProps = {
  session: Session; stats?: Library; logout: (s: Session) => void
  links: boolean; changeLinks: (value: boolean) => void
}

function AccountPanel({ session, stats, logout, links, changeLinks }: AccountProps) {
  const [changing, setChanging] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  async function changePassword(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.password(current, next)
      setNext('')
      setCurrent('')
      setChanging(false)
      setSuccess(true)
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <div className="stack">
    <div className="profile">
      <span className="avatar">{session.user?.username[0]?.toUpperCase()}</span>
      <div>
        <strong>{session.user?.username}</strong>
        {stats && <small>В коллекции {stats.total} · {bytes(stats.bytes)}</small>}
      </div>
    </div>
    {success && <p className="notice">Пароль изменён. Остальные сессии завершены, ключи API отозваны.</p>}
    {changing ? <form className="stack" onSubmit={changePassword}>
      <PasswordInput label="Текущий пароль" value={current} onChange={setCurrent} />
      <PasswordInput label="Новый пароль" value={next} onChange={setNext} fresh />
      <p className="muted">Остальные сессии завершатся, все ключи API будут отозваны.</p>
      <div className="actions">
        <button className="button primary" disabled={busy}>Сменить пароль</button>
        <button className="button" type="button" onClick={() => { setChanging(false); setError('') }}>Отмена</button>
      </div>
    </form> : <>
      <label className="transfer-setting">
        <input type="checkbox" checked={links} onChange={e => changeLinks(e.target.checked)} />
        <span>Временные ссылки при перетаскивании
          <small>Для приложений, которые принимают только URL. Любой со ссылкой сможет скачать этот файл без входа в течение двух минут. Настройка действует в этом браузере.</small>
        </span>
      </label>
      <button className="account-item" onClick={() => { setChanging(true); setSuccess(false) }}>Сменить пароль <ChevronRight size={18} /></button>
      <button className="account-item danger" disabled={busy} onClick={async () => {
        setBusy(true)
        try { logout(await api.logout()) } catch (e) { setError(errorMessage(e)); setBusy(false) }
      }}>Выйти из аккаунта <LogOut size={18} /></button>
    </>}
    <ErrorLine text={error} />
  </div>
}

export function AccountDialog({ keys, close, ...account }: AccountProps & {
  keys: boolean; close: () => void
}) {
  const [view, setView] = useState(keys ? 'keys' : 'account')
  return <Dialog title="Настройки" close={close} className="account-dialog">
    <div className="stack">
      <h2>Настройки</h2>
      <div className="tabs">
        <button aria-pressed={view === 'account'} onClick={() => setView('account')}><CircleUserRound size={17} />Аккаунт</button>
        <button aria-pressed={view === 'keys'} onClick={() => setView('keys')}><KeyRound size={17} />Ключи API</button>
      </div>
      {view === 'keys' ? <ApiKeys /> : <AccountPanel {...account} />}
    </div>
  </Dialog>
}
