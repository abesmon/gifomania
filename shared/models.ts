import type { ImageMime, MediaKind } from './media.ts'

export type User = { id: string; username: string }
export type Provider = { id: string; name: string }
export type Session = {
  user: User | null
  registrationOpen: boolean
  setupRequired: boolean
  setupFromEnv: boolean
  maxBytes: number
  maxVideoBytes: number
  maxVideoSeconds: number
  providers: Provider[]
}

export type Processing = {
  stage: 'checking' | 'converting' | 'optimizing' | 'rendering' | 'saving'
  percent: number | null
}

export const collectionColors = ['violet', 'blue', 'mint', 'yellow', 'orange', 'pink'] as const
export type CollectionColor = typeof collectionColors[number]
export type Collection = {
  id: string
  name: string
  color: CollectionColor
  count: number
  createdAt: string
}
export type MembershipChanges = { add?: string[]; remove?: string[] }

export type Metadata = {
  kind: MediaKind
  title: string
  description: string
  tags: string[]
  vibe: string
  emoji: string
  favorite: boolean
}

export type Attribution = {
  name: string
  url?: string
  author?: string
  license?: string
  licenseUrl?: string
}

export type Media = {
  id: string
  mimeType: ImageMime
  width: number
  height: number
  fileUrl: string
  previewUrl: string
  size: number
  durationMs: number
  filename: string
}

export type Reaction = Media & Metadata & {
  collectionIds: string[]
  source: Attribution | null
  stickerFile: { filename: string; size: number; url: string } | null
  createdAt: string
  updatedAt: string
}

export type Pick = Media & Omit<Metadata, 'favorite'>
export type SearchResult = {
  key: string
  title: string
  width: number
  height: number
  previewUrl: string
  source: Attribution
}

export type Page<T> = { items: T[]; total: number; offset: number; limit: number }
export type SearchPage = { items: SearchResult[]; nextOffset: number | null }
export type Facet = { name: string; count: number }
export type Library = {
  total: number
  favorites: number
  bytes: number
  tags: Facet[]
  vibes: Facet[]
  collections: Collection[]
}
export type SortOrder = 'newest' | 'oldest' | 'title' | 'largest'
export type ApiToken = { id: string; name: string; createdAt: string; lastUsedAt: string | null }
export type ErrorResponse = { code: string; message: string; existing?: Reaction }
