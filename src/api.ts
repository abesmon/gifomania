import type { ApiToken, ErrorResponse, Gif, Library, Metadata, Page, Pick, SearchPage, Session } from '../shared/models.ts'

export class ApiError extends Error {
  code: string
  existing?: Gif
  constructor(data: ErrorResponse) {
    super(data.message)
    this.code = data.code
    this.existing = data.existing
  }
}

export const errorMessage = (e: unknown) => e instanceof ApiError ? e.message : 'Не удалось связаться с сервером. Проверьте соединение.'

async function request<T>(path: string, method = 'GET', data?: object, signal?: AbortSignal): Promise<T> {
  const form = data instanceof FormData
  const res = await fetch('/api/v1' + path, {
    method,
    signal,
    headers: data && !form ? { 'Content-Type': 'application/json' } : {},
    body: data ? form ? data : JSON.stringify(data) : undefined,
  })
  if (res.status === 204) return undefined as T
  if (!res.ok) {
    const fallback = { code: 'error', message: res.status === 413 ? 'Файл слишком большой.' : 'Ошибка сервера. Попробуйте ещё раз.' }
    const error = await res.json().catch(() => fallback) as ErrorResponse
    if (error.code === 'unauthorized') window.dispatchEvent(new Event('sessionexpired'))
    throw new ApiError(error.message ? error : fallback)
  }
  return res.json()
}

export const api = {
  session: () => request<Session>('/session'),
  auth: (action: 'login' | 'register', data: { username: string; password: string; setupCode?: string }) =>
    request<Session>('/auth/' + action, 'POST', data),
  logout: () => request<Session>('/auth/logout', 'POST'),
  password: (currentPassword: string, newPassword: string) =>
    request<Session>('/auth/password', 'POST', { currentPassword, newPassword }),
  tokens: () => request<ApiToken[]>('/tokens'),
  createToken: (name: string) => request<ApiToken & { token: string }>('/tokens', 'POST', { name }),
  revokeToken: (id: string) => request<void>('/tokens/' + id, 'DELETE'),
  stats: (signal: AbortSignal) => request<Library>('/library', 'GET', undefined, signal),
  list: (query: URLSearchParams, signal: AbortSignal) => request<Page<Gif>>('/gifs?' + query, 'GET', undefined, signal),
  upload: (file: File) => {
    const data = new FormData()
    data.append('file', file)
    return request<Gif>('/gifs', 'POST', data)
  },
  save: (id: string, data: Partial<Metadata>) => request<Gif>('/gifs/' + id, 'PATCH', data),
  remove: (id: string) => request<void>('/gifs/' + id, 'DELETE'),
  transfer: (id: string, key: string) => request<{ expiresAt: string }>('/gifs/' + id + '/transfer', 'POST', { key }),
  picks: async (): Promise<Pick[]> => {
    const res = await fetch('/picks/index.json')
    if (!res.ok) throw new Error('picks')
    return res.json()
  },
  addPick: (id: string) => request<Gif>('/picks/' + id, 'POST'),
  search: (provider: string, q: string, offset: number, signal: AbortSignal) =>
    request<SearchPage>('/sources/' + provider + '/search?' + new URLSearchParams({ q, offset: String(offset) }), 'GET', undefined, signal),
  import: (provider: string, key: string) => request<Gif>('/sources/' + provider + '/import', 'POST', { key }),
}
