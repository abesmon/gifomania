import { useEffect, useRef, useState } from 'react'
import type { MediaKind } from '../shared/media.ts'
import type { Facet, Library, Pick, SortOrder } from '../shared/models.ts'
import { searchable, terms } from '../shared/search.ts'
import { api, ApiError, errorMessage } from './api.ts'
import { keyOf, type Card } from './Media.tsx'

export type View = 'picks' | 'mine' | 'favorites' | 'online'
export const titles = { picks: 'Готовые реакции', mine: 'Моя коллекция', favorites: 'Избранное', online: 'Поиск в сети' }
export type Filter = { search: string; tag: string; vibe: string; kind: MediaKind | ''; sort: SortOrder }
export const defaults: Filter = { search: '', tag: '', vibe: '', kind: '', sort: 'newest' }

function facets(values: string[]): Facet[] {
  const counts = new Map<string, number>()
  for (const name of values) counts.set(name, (counts.get(name) ?? 0) + 1)
  return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
}

export function useStats(userId: string | undefined, revision: number, folderId?: string) {
  const [data, setData] = useState<Library & { folderId?: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!userId) { setData(undefined); return }
    const controller = new AbortController()
    setError('')
    api.stats(controller.signal, folderId).then(result => {
      if (!controller.signal.aborted) setData({ ...result, folderId })
    }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)) })
    return () => controller.abort()
  }, [userId, revision, folderId])
  return { data, error, tags: data?.folderId === folderId ? data?.tags ?? [] : [],
    vibes: data?.folderId === folderId ? data?.vibes ?? [] : [] }
}

type Options = {
  view: View
  collection?: string
  filter: Filter
  provider: string
  submitted: string
  revision: number
}

type Results = {
  query: string
  items: Card[]
  total?: number
  next: number | null
  error?: string
  missingFolder?: boolean
}

export function useCatalog({ view, collection, filter, provider, submitted, revision }: Options) {
  const [picks, setPicks] = useState<Pick[]>([])
  const [results, setResults] = useState<Results>()
  const [loading, setLoading] = useState(true)
  const active = useRef<AbortController | null>(null)
  const remote = view === 'online'
  const { search, tag, vibe, kind, sort } = filter
  const query = JSON.stringify([view, collection, remote ? submitted : search, tag, vibe, kind, sort, provider])
  const visible = results?.query === query ? results : undefined
  const localRevision = remote || view === 'picks' ? 0 : revision

  async function load(append = false) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setLoading(true)
    try {
      const offset = append ? visible?.next ?? 0 : 0
      let items: Card[] = append ? [...(visible?.items ?? [])] : []
      let total: number | undefined
      let next: number | null = null
      if (view === 'picks') {
        const data = picks.length ? picks : await api.picks()
        if (!picks.length && !signal.aborted) setPicks(data)
        const tokens = terms(search)
        items = data.filter(item =>
          (!kind || item.kind === kind) && (!tag || item.tags.includes(tag)) && (!vibe || item.vibe === vibe) &&
          tokens.every(token => searchable(item).includes(token)))
        total = items.length
      } else if (remote) {
        if (submitted) {
          const page = await api.search(provider, submitted, offset, signal, kind === 'image')
          items.push(...page.items)
          next = page.nextOffset
        }
      } else {
        const params = new URLSearchParams({ q: search, sort })
        if (collection) params.set('collection', collection)
        if (kind) params.set('kind', kind)
        if (tag) params.set('tag', tag)
        if (vibe) params.set('vibe', vibe)
        if (view === 'favorites') params.set('favorite', 'true')
        // Refresh the already displayed range after an edit, even on the second page.
        const end = append ? offset + 40 : Math.max(40, visible?.items.length ?? 0)
        let start = offset
        const seen = new Set(items.map(keyOf))
        do {
          params.set('offset', String(start))
          params.set('limit', String(Math.min(100, end - start)))
          const page = await api.list(params, signal)
          total = page.total
          for (const item of page.items) {
            if (!seen.has(item.id)) items.push(item)
            seen.add(item.id)
          }
          if (!page.items.length) break
          start += page.items.length
          next = start < total ? start : null
        } while (next && start < end)
      }
      if (!signal.aborted) setResults({ items, total, query, next })
    } catch (e) {
      if (!signal.aborted) setResults({
        ...(visible ?? { items: [], next: null, query }), error: errorMessage(e),
        missingFolder: e instanceof ApiError && e.code === 'collection_not_found',
      })
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }

  useEffect(() => {
    setLoading(true)
    const timer = setTimeout(() => void load(), search && !remote && view !== 'picks' ? 165 : 0)
    return () => { clearTimeout(timer); active.current?.abort() }
  }, [query, localRevision])

  return {
    items: visible?.items ?? [], loading: loading || !visible, total: visible?.total, error: visible?.error,
    retry: () => load(), missingFolder: visible?.missingFolder,
    more: visible?.next != null ? () => load(true) : null,
    pickTags: facets(picks.flatMap(p => p.tags)), pickVibes: facets(picks.map(p => p.vibe)),
  }
}
