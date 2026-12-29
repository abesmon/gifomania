export function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е')
    .replaceAll('\uFE0F', '').trim()
}

export function terms(query: string) {
  return normalize(query).split(/\s+/).map(term => {
    const word = term.replace(/^#/, '')
    // Match common case endings (клавиатура → на клавиатуре). Keep short
    // stems, file names, emoji and explicit facet filters as entered.
    if (!/^[а-я]+$/.test(word)) return word
    const stem = word.replace(/(?:ами|ями|ах|ях|ам|ям|ом|ем|ой|ою|ов|ев|[аеиуыяю])$/, '')
    return stem.length >= 4 ? stem : word
  }).filter(Boolean)
}

export function searchable(item: {
  title: string; description: string; filename: string; tags: string[]; vibe: string; emoji: string
}) {
  return normalize([item.title, item.description, item.filename, ...item.tags, item.vibe, item.emoji].join(' '))
}
