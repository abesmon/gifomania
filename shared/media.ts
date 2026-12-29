export const kinds = ['gif', 'meme', 'image', 'sticker'] as const
export type MediaKind = typeof kinds[number]
export const stickerMaxBytes = 1024 * 1024

// The collection category is editable. Only the decoded file determines its MIME type.
export const extensions = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
} as const
export type ImageMime = keyof typeof extensions

export function formatName(mime: ImageMime) {
  return mime === 'image/webp' ? 'WebP' : extensions[mime].toUpperCase()
}

export const originalName = (mime: ImageMime) => 'original.' + extensions[mime]
