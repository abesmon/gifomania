import type { MediaKind } from '../shared/media.ts'
import type { ApiToken, Collection, CollectionColor, ErrorResponse, MembershipChanges, Reaction, Library, Metadata, Page, Pick, Processing, SearchPage, Session } from '../shared/models.ts'

export class ApiError extends Error {
  code: string
  existing?: Reaction
  constructor(data: ErrorResponse) {
    super(data.message)
    this.code = data.code
    this.existing = data.existing
  }
}

export const errorMessage = (e: unknown) => e instanceof ApiError ? e.message : 'Не удалось связаться с сервером. Проверьте соединение.'

function apiError(status: number, error?: ErrorResponse | null) {
  if (error?.code === 'unauthorized') window.dispatchEvent(new Event('sessionexpired'))
  return new ApiError(error?.message ? error : {
    code: 'error', message: status === 413 ? 'Файл слишком большой.' : 'Ошибка сервера. Попробуйте ещё раз.',
  })
}

async function request<T>(path: string, method = 'GET', data?: object, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/v1' + path, {
    method,
    signal,
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
  })
  if (res.status === 204) return undefined as T
  if (!res.ok) throw apiError(res.status, await res.json().catch(() => null))
  return res.json()
}

export type UploadProgress = Processing | { stage: 'uploading'; percent: number | null }
export const isVideo = (file: File) => /\.mp4$/i.test(file.name) || file.type === 'video/mp4'
export const isStickerSource = (file: File) => /\.(tgs|webm)$/i.test(file.name) || file.type === 'video/webm'

// XHR reports bytes sent. Once the body is transferred the POST stays open
// until processing is done. Only slow requests need a separate progress check.
async function upload(file: File, onProgress: (progress: UploadProgress) => void, signal: AbortSignal, kind?: MediaKind, collection?: string) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
  const xhr = new XMLHttpRequest()
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  async function poll() {
    try {
      const state = await request<Processing | undefined>('/uploads/' + id, 'GET', undefined, stop.signal)
      if (state && !stop.signal.aborted) onProgress(state)
    } catch { /* The original request still reports success or failure. */ }
    if (!stop.signal.aborted) timer = setTimeout(poll, 500)
  }
  const abort = () => xhr.abort()
  try {
    return await new Promise<Reaction>((resolve, reject) => {
      signal.throwIfAborted()
      const data = new FormData()
      if (kind || collection) data.append('metadata', JSON.stringify({ kind, collectionIds: collection ? [collection] : undefined }))
      data.append('file', file)
      xhr.upload.onprogress = event => {
        const percent = event.lengthComputable && event.total ? Math.floor(100 * event.loaded / event.total) : null
        onProgress({ stage: 'uploading', percent })
      }
      xhr.upload.onload = () => {
        onProgress({ stage: isVideo(file) || isStickerSource(file) ? 'checking' : 'saving', percent: null })
        timer = setTimeout(poll, 350)
      }
      xhr.onload = () => {
        if (xhr.status === 201 && xhr.response?.id) resolve(xhr.response)
        else reject(apiError(xhr.status, xhr.response))
      }
      xhr.onerror = xhr.ontimeout = () => reject(new Error('Upload failed'))
      xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
      signal.addEventListener('abort', abort, { once: true })
      xhr.open('POST', '/api/v1/gifs')
      xhr.setRequestHeader('X-Upload-Id', id)
      xhr.responseType = 'json'
      xhr.send(data)
    })
  } finally {
    clearTimeout(timer)
    stop.abort()
    signal.removeEventListener('abort', abort)
  }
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
  stats: (signal: AbortSignal, facetsFor?: string) =>
    request<Library>('/library' + (facetsFor ? '?facetsFor=' + facetsFor : ''), 'GET', undefined, signal),
  createCollection: (name: string, color: CollectionColor, itemIds?: string[]) =>
    request<Collection>('/collections', 'POST', { name, color, itemIds }),
  updateCollection: (id: string, name: string, color: CollectionColor) =>
    request<Collection>('/collections/' + id, 'PATCH', { name, color }),
  deleteCollection: (id: string) => request<void>('/collections/' + id, 'DELETE'),
  changeItems: (id: string, changes: MembershipChanges, signal?: AbortSignal) =>
    request<Collection>('/collections/' + id + '/items', 'PATCH', changes, signal),
  get: (id: string, signal?: AbortSignal) => request<Reaction>('/gifs/' + id, 'GET', undefined, signal),
  list: (query: URLSearchParams, signal: AbortSignal) => request<Page<Reaction>>('/gifs?' + query, 'GET', undefined, signal),
  upload,
  save: (id: string, data: Partial<Metadata>) => request<Reaction>('/gifs/' + id, 'PATCH', data),
  remove: (id: string) => request<void>('/gifs/' + id, 'DELETE'),
  transfer: (id: string, key: string) => request<{ expiresAt: string }>('/gifs/' + id + '/transfer', 'POST', { key }),
  picks: async (): Promise<Pick[]> => {
    const res = await fetch('/picks/index.json')
    if (!res.ok) throw new Error('picks')
    return res.json()
  },
  addPick: (id: string, folderId?: string) =>
    request<Reaction>('/picks/' + id, 'POST', folderId ? { collectionIds: [folderId] } : undefined),
  search: (provider: string, q: string, offset: number, signal: AbortSignal, pictures: boolean) => {
    const params = new URLSearchParams({ q, offset: String(offset) })
    if (pictures) params.set('media', 'image')
    return request<SearchPage>('/sources/' + provider + '/search?' + params, 'GET', undefined, signal)
  },
  import: (provider: string, key: string) => request<Reaction>('/sources/' + provider + '/import', 'POST', { key }),
}
